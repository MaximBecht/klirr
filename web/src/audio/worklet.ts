// The AudioWorklet processor: runs the Klirr engine (WebAssembly) on the audio thread.
//
// Worklets cannot fetch, so the main thread sends the module bytes in an `init` message.
// Until the engine is ready the processor outputs silence.

import { KlirrDsp, instantiate } from './dsp';
import {
  METER_HZ,
  type FromWorklet,
  type MetronomeState,
  type ToWorklet,
  type TunerState,
} from './messages';
import { PROCESSOR_NAME } from './messages';
import { LoopbackProbe } from './probe';

// AudioWorkletGlobalScope globals (not part of the DOM typings).
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

/** What may arrive while the engine loads, to be done once it is ready. */
const EARLY: ReadonlySet<ToWorklet['type']> = new Set([
  'models',
  'recording',
  'ir',
  'rig',
  'node-params',
  'node-bypass',
]);

class KlirrProcessor extends AudioWorkletProcessor {
  private dsp: KlirrDsp | null = null;
  private inputChannel = 0;
  /** The latest tuner setting; one that arrives while the engine loads applies once it is ready. */
  private tuner: TunerState = { on: false, mute: false };
  /** The latest metronome setting; as above. */
  private metronome: MetronomeState | null = null;
  /** Changes to the rig that arrived while the engine loads, for when it is ready. */
  private early: ToWorklet[] = [];
  /** The latency last reported. */
  private latency = 0;
  private framesSinceMeters = 0;
  /** A latency measurement in progress; it replaces the output while it runs. */
  private probe: LoopbackProbe | null = null;
  private readonly framesPerMeter = Math.round(sampleRate / METER_HZ);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => {
      void this.onMessage(e.data);
    };
  }

  private post(msg: FromWorklet, transfer: Transferable[] = []): void {
    this.port.postMessage(msg, transfer);
  }

  private async onMessage(msg: ToWorklet): Promise<void> {
    if (!this.dsp && EARLY.has(msg.type)) {
      this.early.push(msg);
      return;
    }
    switch (msg.type) {
      case 'init':
        this.tuner = msg.tuner;
        this.metronome = msg.metronome;
        try {
          const dsp = new KlirrDsp(await instantiate(msg.wasm), sampleRate);
          msg.params.forEach((v, i) => {
            dsp.setParam(i, v);
          });
          dsp.setTuner(this.tuner.on, this.tuner.mute);
          dsp.setMetronome(this.metronome.on, this.metronome.rhythm);
          for (const m of msg.models) dsp.loadModel(m.id, m.prepared);
          for (const r of msg.recordings) {
            dsp.loadRecording(r.key, r.samples, r.channels, r.sampleRate);
          }
          // One that is refused was checked when it was loaded.
          for (const ir of msg.irs) dsp.loadIr(ir.key, ir.samples, ir.sampleRate);
          const refused = msg.rig && dsp.setTopology(msg.rig);
          if (refused) {
            this.post({ type: 'rig-refused', error: refused });
            return;
          }
          dsp.reset(); // start from the stored settings, not a glide from the defaults
          this.inputChannel = msg.inputChannel;
          this.dsp = dsp;
          this.latency = dsp.latencySamples;
          this.post({ type: 'ready', latencySamples: this.latency });
          for (const m of this.early.splice(0)) void this.onMessage(m);
        } catch (err) {
          this.post({ type: 'error', message: String(err) });
        }
        break;
      case 'params':
        for (const [i, v] of msg.changes) this.dsp?.setParam(i, v);
        break;
      case 'models':
        // A model that is refused shows in the graph that needs it.
        for (const m of msg.models) this.dsp?.loadModel(m.id, m.prepared);
        break;
      case 'rig':
        if (this.dsp) this.post({ type: 'rig-result', error: this.dsp.setTopology(msg.rig) });
        break;
      case 'node-params':
        for (const [node, name, v] of msg.changes) this.dsp?.setNodeParam(node, name, v);
        break;
      case 'node-bypass':
        this.dsp?.setNodeBypass(msg.node, msg.bypass);
        break;
      case 'node-action':
        for (const node of msg.nodes) this.dsp?.nodeAction(node, msg.action);
        break;
      case 'input-channel':
        this.inputChannel = msg.channel;
        break;
      case 'ir': {
        const code = this.dsp ? this.dsp.loadIr(msg.key, msg.samples, msg.sampleRate) : 100;
        this.post({ type: 'ir-result', code });
        break;
      }
      case 'recording': {
        const error =
          this.dsp?.loadRecording(msg.key, msg.samples, msg.channels, msg.sampleRate) ?? null;
        this.post({ type: 'recording-result', error });
        break;
      }
      case 'tuner':
        this.tuner = { on: msg.on, mute: msg.mute };
        this.dsp?.setTuner(msg.on, msg.mute);
        break;
      case 'metronome':
        this.metronome = { on: msg.on, rhythm: msg.rhythm };
        this.dsp?.setMetronome(msg.on, msg.rhythm);
        break;
      case 'measure-latency':
        // Created here, between process() calls, so the audio thread never allocates.
        this.probe ??= new LoopbackProbe(sampleRate);
        break;
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const first = out?.[0];
    if (!this.dsp || !out || !first) return true;

    const input = inputs[0];
    const source = input?.[this.inputChannel] ?? input?.[0];
    const [left, right] = this.dsp.process(source, first.length);
    if (this.probe) {
      const running = this.probe.process(source, first);
      for (let c = 1; c < out.length; c++) out[c]?.set(first);
      if (!running) {
        const done = this.probe.result;
        this.probe = null;
        // Drop the clicks the amp heard through the cable (delay and reverb tails).
        this.dsp.reset();
        if (done) this.post({ type: 'latency-result', result: done });
      }
    } else {
      first.set(left);
      out[1]?.set(right);
    }

    this.framesSinceMeters += first.length;
    if (this.framesSinceMeters >= this.framesPerMeter) {
      this.framesSinceMeters = 0;
      this.post({ type: 'meters', ...this.dsp.takeMeters() });
      const taps = this.dsp.takeTaps();
      if (taps) this.post({ type: 'taps', data: taps }, [taps]);
      const latency = this.dsp.latencySamples;
      if (latency !== this.latency) {
        this.latency = latency;
        this.post({ type: 'latency', samples: latency });
      }
    }
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, KlirrProcessor);
