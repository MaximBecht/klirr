// The browser's audio engine: devices, the AudioContext and the worklet node, which runs the
// wasm engine on the audio thread.

import { DEFAULT_PREFS, toRhythm, type Rhythm } from '../metronome';
import wasmUrl from '../wasm/klirr.wasm?url';
import workletUrl from './worklet.ts?worker&url';
import type { FlatGraph } from '../graph';
import { NAM_PREFIX } from '../models/types';
import type { Sound } from '../samples/sound';
import { IR_ERRORS, type Utf8 } from './dsp';
import {
  PROCESSOR_NAME,
  type FromWorklet,
  type PreparedModel,
  type CustomIr,
  type Recording,
  type ToWorklet,
  type MetronomeState,
  type TunerState,
} from './messages';
import { DropoutWatch } from './dropouts';
import { decodeIr, type Ir } from './ir';
import { NodeChanges, withNodeBypass, withNodeParam } from './node-changes';
import { summarise } from './probe';
import { parseTaps } from './taps';
import type {
  AmpEngine,
  DeviceInfo,
  Devices,
  Dropouts,
  EngineState,
  LatencyEstimate,
  Measurement,
  Meters,
  StartOptions,
  Tap,
} from './types';

/** True if the browser can choose the output device (Chrome, Edge). */
const outputSelectionSupported =
  typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

const PARAM_FLUSH_MS = 15;
/** The test tone: concert A at −20 dBFS, as in the desktop app (`klirr_native::tone`). */
const TONE_HZ = 440;
const TONE_LEVEL = 0.1;
/** Time constant of the tone's fades, in seconds. */
const TONE_FADE_S = 0.008;

let wasmBytes: Promise<ArrayBuffer> | null = null;
/** The wasm module's bytes, fetched once. */
export function loadWasm(): Promise<ArrayBuffer> {
  wasmBytes ??= fetch(wasmUrl).then((r) => {
    if (!r.ok) throw new Error(`could not load the engine (${r.status})`);
    return r.arrayBuffer();
  });
  return wasmBytes;
}

/** Turns the browser's device list into the UI's, without the system's alias entries. */
function toDevices(devices: MediaDeviceInfo[], fallback: string): DeviceInfo[] {
  return devices
    .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({
      id: d.deviceId,
      label: d.label || `${fallback} ${String(i + 1)}`,
      channels: null,
      isDefault: false,
    }));
}

export class AudioEngine implements AmpEngine {
  onMeters: (m: Meters) => void = () => undefined;
  onTaps: (taps: Tap[]) => void = () => undefined;
  onStateChange: (s: EngineState) => void = () => undefined;
  onDeviceLost: (message: string) => void = () => undefined;

  readonly canChooseOutput = outputSelectionSupported;
  readonly labelsNeedPermission = true;
  readonly estimateSource = 'the browser';

  private state: EngineState = 'stopped';
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  /** Between the worklet and the output: faded out while the test tone sounds. */
  private amp: GainNode | null = null;
  private tone: { osc: OscillatorNode; gain: GainNode } | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private latencySamples = 0;
  private pending = new Map<number, number>();
  private readonly pendingNodes = new NodeChanges();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** The rig to run, kept current with the changes to its nodes; null for the default rig. */
  private rig: FlatGraph | null = null;
  /** Counts the graphs set, to tell whether a refused one is still the latest. */
  private rigVersion = 0;
  private rigWaiters: ((error: Utf8 | null) => void)[] = [];
  /** The NAM models for rigs, prepared for the worklet, by id. */
  private readonly models = new Map<string, Uint8Array>();
  /** Those the worklet has. */
  private readonly sentModels = new Set<string>();
  /** The custom IRs for cabinets, by key. */
  private readonly irs = new Map<string, Ir>();
  /** The recordings for sample players, by key. */
  private readonly recordings = new Map<string, Sound>();
  private recordingWaiters: ((error: Utf8 | null) => void)[] = [];
  private tuner: TunerState = { on: false, mute: false };
  private metronome: MetronomeState = { on: false, rhythm: toRhythm(DEFAULT_PREFS) };
  private irWaiters: ((code: number) => void)[] = [];
  private abortStart: (() => void) | null = null;
  private measureWaiter: ((m: Measurement) => void) | null = null;
  private readonly dropoutWatch = new DropoutWatch();
  private dropoutTimer: ReturnType<typeof setInterval> | null = null;

  get running(): boolean {
    return this.state === 'running';
  }

  get hasInput(): boolean {
    return this.stream !== null;
  }

  /** Lists audio devices. Labels are empty until the user has allowed microphone access. */
  async listDevices(): Promise<Devices> {
    const all = await navigator.mediaDevices.enumerateDevices();
    return {
      inputs: toDevices(
        all.filter((d) => d.kind === 'audioinput'),
        'Input',
      ),
      outputs: toDevices(
        all.filter((d) => d.kind === 'audiooutput'),
        'Output',
      ),
    };
  }

  watchDevices(onChange: () => void): void {
    navigator.mediaDevices.addEventListener('devicechange', onChange);
  }

  /** The browser does not say what buffers the device runs with. */
  bufferFrames(): null {
    return null;
  }

  async start(opts: StartOptions): Promise<void> {
    if (this.state !== 'stopped') return;
    this.setState('starting');
    // Create the context synchronously inside the gesture; awaiting first can leave it
    // suspended in some browsers.
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const cancelled = () => this.ctx !== ctx;
    try {
      const setup = Promise.all([loadWasm(), ctx.audioWorklet.addModule(workletUrl)]);
      setup.catch(() => undefined); // awaited below; avoid an unhandled rejection meanwhile
      const stream = opts.input ? await openInput(opts.inputDeviceId) : null;
      if (cancelled()) {
        if (stream) closeInput(stream);
        return;
      }
      this.stream = stream;
      const [wasm] = await setup;
      if (cancelled()) return;

      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        // Keep both input channels apart, so "input 2" really is the right channel.
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      });
      this.node = node;
      const ready = new Promise<void>((resolve, reject) => {
        this.abortStart = () => {
          reject(new Error('stopped'));
        };
        node.port.onmessage = (e: MessageEvent<FromWorklet>) => {
          const msg = e.data;
          if (msg.type === 'ready') {
            this.latencySamples = msg.latencySamples;
            resolve();
          } else if (msg.type === 'error') {
            reject(new Error(msg.message));
          } else if (msg.type === 'rig-refused') {
            reject(new Error(`the rig: ${new TextDecoder().decode(msg.error)}`));
          } else {
            this.onWorkletMessage(msg);
          }
        };
      });
      const copy = wasm.slice(0);
      const recordings = [...this.recordings].map(([key, sound]) => toRecording(key, sound));
      const irs = [...this.irs].map(([key, ir]) => toCustomIr(key, ir));
      this.sentModels.clear();
      this.post(
        {
          type: 'init',
          wasm: copy,
          params: opts.params,
          inputChannel: opts.inputChannel,
          tuner: this.tuner,
          metronome: this.metronome,
          models: this.rig ? this.unsentModels(this.rig) : [],
          recordings,
          irs,
          rig: this.rig && utf8(JSON.stringify(this.rig)),
        },
        [copy, ...[...recordings, ...irs].map((r) => r.samples.buffer)],
      );
      await ready;
      this.abortStart = null;
      if (cancelled()) return;

      if (stream) this.connectInput(stream);
      this.amp = new GainNode(ctx);
      node.connect(this.amp).connect(ctx.destination);
      if (opts.outputDeviceId) await this.setOutputDevice(opts.outputDeviceId);
      await ctx.resume();
      this.watchDropouts(ctx);
      this.setState('running');
    } catch (err) {
      if (cancelled()) return;
      await this.stop();
      throw err;
    }
  }

  async stop(): Promise<void> {
    if (this.dropoutTimer !== null) clearInterval(this.dropoutTimer);
    this.dropoutTimer = null;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.pending.clear();
    this.pendingNodes.clear();
    this.source?.disconnect();
    this.node?.disconnect();
    this.amp?.disconnect();
    this.tone?.osc.stop();
    this.tone?.gain.disconnect();
    this.amp = this.tone = null;
    if (this.node) this.node.port.onmessage = null;
    if (this.stream) closeInput(this.stream);
    const ctx = this.ctx;
    this.ctx = this.node = this.source = this.stream = null;
    // Kept for the next start.
    for (const w of this.irWaiters.splice(0)) w(0);
    for (const w of this.rigWaiters.splice(0)) w(null);
    for (const w of this.recordingWaiters.splice(0)) w(null);
    this.measureWaiter?.({ ok: false, reason: 'stopped' });
    this.measureWaiter = null;
    this.abortStart?.();
    this.abortStart = null;
    this.setState('stopped');
    if (ctx && ctx.state !== 'closed') await ctx.close();
  }

  /** Queues a parameter change; changes are sent together every few milliseconds. */
  setParam(index: number, value: number): void {
    if (!this.node) return;
    this.pending.set(index, value);
    this.flushSoon();
  }

  async setRig(rig: FlatGraph): Promise<void> {
    const before = this.rig;
    const version = ++this.rigVersion;
    this.rig = rig;
    this.pendingNodes.clear(); // the graph brings every value along
    if (!this.node) return;
    const result = new Promise<Utf8 | null>((resolve) => this.rigWaiters.push(resolve));
    const models = this.unsentModels(rig);
    if (models.length > 0) this.post({ type: 'models', models });
    this.post({ type: 'rig', rig: utf8(JSON.stringify(rig)) });
    const error = await result;
    if (error) {
      if (version === this.rigVersion) this.rig = before;
      throw new Error(new TextDecoder().decode(error));
    }
  }

  /** Takes a NAM model, from `prepareModel`, for rigs to use as node type `nam:` + id. */
  addModel(id: string, prepared: Uint8Array): void {
    this.models.set(id, prepared);
  }

  /** The models `rig` uses that the worklet lacks, which are now on their way to it. */
  private unsentModels(rig: FlatGraph): PreparedModel[] {
    const out: PreparedModel[] = [];
    for (const { type } of rig.nodes) {
      if (!type.startsWith(NAM_PREFIX)) continue;
      const id = type.slice(NAM_PREFIX.length);
      const prepared = this.models.get(id);
      if (!prepared || this.sentModels.has(id)) continue;
      this.sentModels.add(id);
      out.push({ id: utf8(id), prepared });
    }
    return out;
  }

  setNodeParam(node: string, name: string, value: number): void {
    if (this.rig) this.rig = withNodeParam(this.rig, node, name, value);
    if (!this.node) return;
    this.pendingNodes.set(node, name, value);
    this.flushSoon();
  }

  setNodeBypass(node: string, bypass: boolean): void {
    if (this.rig) this.rig = withNodeBypass(this.rig, node, bypass);
    if (this.node) this.post({ type: 'node-bypass', node: utf8(node), bypass });
  }

  nodeAction(nodes: readonly string[], action: string): void {
    // In one message, so that no audio is processed between the first and the last.
    if (this.node) this.post({ type: 'node-action', nodes: nodes.map(utf8), action: utf8(action) });
  }

  private flushSoon(): void {
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      if (this.pending.size > 0) this.post({ type: 'params', changes: [...this.pending] });
      this.pending.clear();
      const nodes = this.pendingNodes.take();
      if (nodes.length > 0) {
        this.post({
          type: 'node-params',
          changes: nodes.map(([node, name, value]) => [utf8(node), utf8(name), value]),
        });
      }
    }, PARAM_FLUSH_MS);
  }

  setTestTone(on: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.amp || this.state !== 'running') return;
    if (on && !this.tone) {
      const osc = new OscillatorNode(ctx, { frequency: TONE_HZ });
      const gain = new GainNode(ctx, { gain: 0 });
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      this.tone = { osc, gain };
    }
    const tone = this.tone;
    if (!tone) return;
    const now = ctx.currentTime;
    tone.gain.gain.setTargetAtTime(on ? TONE_LEVEL : 0, now, TONE_FADE_S);
    this.amp.gain.setTargetAtTime(on ? 0 : 1, now, TONE_FADE_S);
    if (!on) {
      // Long after the fade: the oscillator stops and lets go of the graph.
      tone.osc.stop(now + TONE_FADE_S * 10);
      tone.osc.onended = () => {
        tone.gain.disconnect();
      };
      this.tone = null;
    }
  }

  setTuner(on: boolean, mute: boolean): void {
    this.tuner = { on, mute };
    // Before the worklet exists, `init` takes it along.
    if (this.node) this.post({ type: 'tuner', on, mute });
  }

  setMetronome(on: boolean, rhythm: Rhythm): void {
    this.metronome = { on, rhythm };
    if (this.node) this.post({ type: 'metronome', on, rhythm });
  }

  setInputChannel(channel: number): Promise<void> {
    this.post({ type: 'input-channel', channel });
    return Promise.resolve();
  }

  /** Switches the input device while running, or opens the first one. */
  async setInputDevice(deviceId: string, channel: number): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.state !== 'running') return;
    void this.setInputChannel(channel);
    const stream = await openInput(deviceId);
    if (this.ctx !== ctx) {
      closeInput(stream); // audio stopped while the browser asked
      return;
    }
    if (this.stream) closeInput(this.stream);
    this.stream = stream;
    this.connectInput(stream);
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    if (!this.ctx || !outputSelectionSupported) return;
    // `setSinkId` is not in every TypeScript DOM lib version yet.
    const ctx = this.ctx as AudioContext & { setSinkId(id: string): Promise<void> };
    await ctx.setSinkId(deviceId);
  }

  /** Number of channels the current input delivers (1 for a mono device). */
  inputChannelCount(): number {
    const track = this.stream?.getAudioTracks()[0];
    return track?.getSettings().channelCount ?? 2;
  }

  /**
   * The latency the browser reports. Cheap (it reads a few properties), so it can be polled;
   * the output figure can change while running. It misses whatever the browser does not
   * know about: converters, driver buffers and, in some browsers, the whole input side.
   */
  latencyEstimate(): LatencyEstimate | null {
    const ctx = this.ctx;
    if (!ctx || this.state !== 'running') return null;
    const track = this.stream?.getAudioTracks()[0];
    const input = (track?.getSettings() as { latency?: unknown } | undefined)?.latency;
    const inputMs = typeof input === 'number' && Number.isFinite(input) ? input * 1000 : null;
    const outputMs = (ctx.baseLatency + (ctx.outputLatency || 0)) * 1000;
    const engineMs = (this.latencySamples / ctx.sampleRate) * 1000;
    return { inputMs, outputMs, engineMs, totalMs: (inputMs ?? 0) + outputMs + engineMs };
  }

  sampleRate(): number | null {
    return this.state === 'running' && this.ctx ? this.ctx.sampleRate : null;
  }

  /** Times the audio fell behind for good since audio started, and the latency that added. */
  dropouts(): Dropouts | null {
    if (this.state !== 'running') return null;
    return { count: this.dropoutWatch.count, addedMs: this.dropoutWatch.addedMs };
  }

  /** Reads the audio clock ten times a second (two numbers each time: no cost to the audio). */
  private watchDropouts(ctx: AudioContext): void {
    this.dropoutWatch.reset();
    if (this.dropoutTimer !== null) clearInterval(this.dropoutTimer);
    this.dropoutTimer = setInterval(() => {
      this.dropoutWatch.feed(ctx.currentTime, performance.now());
    }, 100);
  }

  /**
   * Measures the real latency over a loopback cable (output → selected input): plays a few
   * clicks in place of the amp and times their return. Takes one to three seconds.
   */
  measureLatency(): Promise<Measurement> {
    if (!this.ctx || !this.node || this.state !== 'running')
      return Promise.resolve({ ok: false, reason: 'stopped' });
    if (this.measureWaiter) return Promise.reject(new Error('a measurement is already running'));
    const result = new Promise<Measurement>((resolve) => {
      this.measureWaiter = resolve;
    });
    this.post({ type: 'measure-latency' });
    return result;
  }

  async loadIr(key: string, bytes: ArrayBuffer): Promise<void> {
    const ir = await decodeIr(bytes, this.ctx?.sampleRate ?? 48000);
    if (this.node) {
      const code = await this.sendIr(key, ir);
      if (code !== 0) throw new Error(IR_ERRORS[code] ?? `error ${code}`);
    }
    this.irs.set(key, ir);
  }

  async loadRecording(key: string, sound: Sound): Promise<void> {
    if (this.node) {
      const result = new Promise<Utf8 | null>((resolve) => this.recordingWaiters.push(resolve));
      const recording = toRecording(key, sound);
      this.post({ type: 'recording', ...recording }, [recording.samples.buffer]);
      const error = await result;
      if (error) throw new Error(new TextDecoder().decode(error));
    }
    this.recordings.set(key, sound);
  }

  private sendIr(key: string, ir: Ir): Promise<number> {
    const result = new Promise<number>((resolve) => this.irWaiters.push(resolve));
    const copy = toCustomIr(key, ir);
    this.post({ type: 'ir', ...copy }, [copy.samples.buffer]);
    return result;
  }

  private connectInput(stream: MediaStream): void {
    if (!this.ctx || !this.node) return;
    this.source?.disconnect();
    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(this.node);
    for (const t of stream.getAudioTracks()) {
      t.onended = () => {
        this.onDeviceLost(
          'The input device stopped (unplugged?). Choose another input or engage again.',
        );
      };
    }
  }

  private onWorkletMessage(msg: FromWorklet): void {
    if (msg.type === 'meters') this.onMeters(msg);
    else if (msg.type === 'taps') this.onTaps(parseTaps(msg.data));
    else if (msg.type === 'ir-result') this.irWaiters.shift()?.(msg.code);
    else if (msg.type === 'recording-result') this.recordingWaiters.shift()?.(msg.error);
    else if (msg.type === 'rig-result') this.rigWaiters.shift()?.(msg.error);
    else if (msg.type === 'latency') this.latencySamples = msg.samples;
    else if (msg.type === 'latency-result' && this.ctx) {
      this.measureWaiter?.(summarise(msg.result, this.ctx.sampleRate, this.latencySamples));
      this.measureWaiter = null;
    }
  }

  private post(msg: ToWorklet, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(msg, transfer);
  }

  private setState(s: EngineState): void {
    this.state = s;
    this.onStateChange(s);
  }

  describeError(err: unknown): string {
    if (err instanceof DOMException) {
      switch (err.name) {
        case 'NotAllowedError':
          return 'Microphone access was blocked. Allow it in the address bar, then try again.';
        case 'NotFoundError':
          return 'No audio input found. Connect your interface or enable line-in.';
        case 'NotReadableError':
          return 'The input is in use by another program, or the driver refused to open it.';
      }
    }
    return err instanceof Error ? err.message : String(err);
  }
}

function utf8(text: string): Utf8 {
  return new TextEncoder().encode(text);
}

/** A copy of a sound for the worklet, which keeps it. */
function toRecording(
  key: string,
  sound: Sound,
): Recording & { samples: Float32Array<ArrayBuffer> } {
  return { ...sound, key: utf8(key), samples: sound.samples.slice() };
}

/** A copy of an IR for the worklet. */
function toCustomIr(key: string, ir: Ir): CustomIr & { samples: Float32Array<ArrayBuffer> } {
  return { ...ir, key: utf8(key), samples: ir.samples.slice() };
}

function closeInput(stream: MediaStream): void {
  for (const t of stream.getTracks()) {
    t.onended = null;
    t.stop();
  }
}

/** Opens an input with all voice processing off: a guitar is not a phone call. */
async function openInput(deviceId: string): Promise<MediaStream> {
  const constraints: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2 },
  };
  if (deviceId) constraints.deviceId = { exact: deviceId };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
  } catch (err) {
    if (deviceId && err instanceof DOMException && err.name === 'OverconstrainedError') {
      // The remembered device is gone; fall back to the default input.
      return openInput('');
    }
    throw err;
  }
}
