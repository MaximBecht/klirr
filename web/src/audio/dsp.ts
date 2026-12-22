// Thin typed wrapper around the klirr-wasm C ABI. Used inside the AudioWorklet, and directly
// in tests (Node can instantiate the same module).

import type { Rhythm } from '../metronome';

interface KlirrExports {
  memory: WebAssembly.Memory;
  klirr_init(sampleRate: number): number;
  klirr_max_block(): number;
  klirr_input_ptr(): number;
  klirr_output_ptr(channel: number): number;
  klirr_process(len: number): void;
  klirr_set_param(index: number, value: number): void;
  klirr_get_param(index: number): number;
  klirr_param_count(): number;
  klirr_param_min(index: number): number;
  klirr_param_max(index: number): number;
  klirr_param_default(index: number): number;
  klirr_param_stepped(index: number): number;
  klirr_take_meters(): number;
  klirr_take_taps(): number;
  klirr_taps_ptr(): number;
  klirr_set_tuner(on: number, mute: number): void;
  klirr_set_metronome(on: number, bpm: number, beats: number, clicks: number, level: number): void;
  klirr_latency_samples(): number;
  klirr_reset(): void;
  klirr_ir_buffer(len: number): number;
  klirr_ir_load(keyLen: number, irSampleRate: number): number;
  klirr_recording_buffer(len: number): number;
  klirr_recording_load(keyLen: number, channels: number, sampleRate: number): number;
  klirr_text_buffer(len: number): number;
  klirr_text_ptr(): number;
  klirr_text_len(): number;
  klirr_set_topology(len: number): number;
  klirr_set_node_param(idLen: number, nameLen: number, value: number): number;
  klirr_set_node_bypass(idLen: number, on: number): number;
  klirr_node_action(idLen: number, nameLen: number): number;
  klirr_catalogue(): number;
  klirr_node_type(typeLen: number, configLen: number): number;
  klirr_model_info(len: number): number;
  klirr_model_prepare(len: number): number;
  klirr_model_load(idLen: number, len: number): number;
}

export interface Meters {
  inputPeak: number;
  outputPeak: number;
  gateOpen: boolean;
  limiterDb: number;
  /** The tuner's pitch in Hz; 0 while it is off or hears no clear note. */
  pitchHz: number;
  /** How clear that pitch is, 0..1. */
  pitchClarity: number;
  /** Where in the bar the metronome is, in beats from 1 on; 0 while it is off. */
  beat: number;
}

/** A block of output. */
export type Stereo = readonly [left: Float32Array, right: Float32Array];

/** Floats `klirr_take_meters` writes. */
const METER_COUNT = 7;

/**
 * UTF-8 text. It is encoded and decoded on the main thread: a worklet has no `TextEncoder`
 * in every browser.
 */
export type Utf8 = Uint8Array;

/** Leaves text for the next call that reads it (see the `klirr-wasm` protocol). */
export function writeText(x: KlirrExports, ...parts: Utf8[]): void {
  const ptr = x.klirr_text_buffer(parts.reduce((n, p) => n + p.length, 0));
  // Reserving the buffer may have grown memory, so take a fresh view.
  const memory = new Uint8Array(x.memory.buffer);
  let at = ptr;
  for (const p of parts) {
    memory.set(p, at);
    at += p.length;
  }
}

/** A copy of the text the last call left. */
export function readText(x: KlirrExports): Utf8 {
  return new Uint8Array(x.memory.buffer, x.klirr_text_ptr(), x.klirr_text_len()).slice();
}

/**
 * What a `.nam` file is, as JSON text. Throws if Klirr cannot play it. Takes tens of
 * milliseconds: not for the audio thread.
 */
export function readModelInfo(x: KlirrExports, file: Uint8Array): Utf8 {
  return modelCall(x, file, (len) => x.klirr_model_info(len));
}

/**
 * A `.nam` file in the form `KlirrDsp.loadModel` takes. Throws if Klirr cannot play it. Takes
 * tens of milliseconds: not for the audio thread.
 */
export function prepareModel(x: KlirrExports, file: Uint8Array): Uint8Array {
  return modelCall(x, file, (len) => x.klirr_model_prepare(len));
}

function modelCall(x: KlirrExports, file: Uint8Array, f: (len: number) => number): Uint8Array {
  writeText(x, file);
  const ok = f(file.length) > 0;
  const out = readText(x);
  if (!ok) throw new Error(new TextDecoder().decode(out));
  return out;
}

/** Messages for the error codes of `klirr_ir_load`. */
export const IR_ERRORS: Record<number, string> = {
  1: 'the impulse response is empty',
  2: 'the impulse response contains invalid samples',
  3: 'the impulse response sample rate is invalid',
  4: 'the impulse response is silent',
  100: 'the engine is not running',
};

export async function instantiate(bytes: BufferSource): Promise<KlirrExports> {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return instance.exports as unknown as KlirrExports;
}

export class KlirrDsp {
  readonly maxBlock: number;
  private readonly x: KlirrExports;
  private buffer: ArrayBuffer | null = null;
  private input = new Float32Array(0);
  private output: Stereo = [this.input, this.input];
  /** The last returned block of output, reused while the block length stays the same. */
  private outputBlock = this.output;
  private meters = new Float32Array(0);

  constructor(exports: KlirrExports, sampleRate: number) {
    this.x = exports;
    if (exports.klirr_init(sampleRate) !== 1) {
      throw new Error(`unsupported sample rate ${sampleRate}`);
    }
    this.maxBlock = exports.klirr_max_block();
    this.refreshViews();
  }

  /** Typed-array views go stale whenever wasm memory grows; rebuild them if it did. */
  private refreshViews(): void {
    const buf = this.x.memory.buffer;
    if (buf === this.buffer) return;
    this.buffer = buf;
    this.input = new Float32Array(buf, this.x.klirr_input_ptr(), this.maxBlock);
    this.output = [
      new Float32Array(buf, this.x.klirr_output_ptr(0), this.maxBlock),
      new Float32Array(buf, this.x.klirr_output_ptr(1), this.maxBlock),
    ];
    this.outputBlock = this.output;
  }

  /**
   * Processes one block. `input` may be undefined (no input connected), which is silence.
   * Returns views of the output; they are only valid until the next call.
   *
   * Runs on the audio thread, so it creates no garbage once the block length is steady:
   * garbage means collector pauses, and a pause can make the browser miss its deadline.
   */
  process(input: Float32Array | undefined, length: number): Stereo {
    this.refreshViews();
    const n = Math.min(length, this.maxBlock);
    if (!input) this.input.fill(0, 0, n);
    else if (input.length === n) this.input.set(input);
    else this.input.set(input.subarray(0, n));
    this.x.klirr_process(n);
    if (this.outputBlock[0].length !== n) {
      const [left, right] = this.output;
      this.outputBlock = [left.subarray(0, n), right.subarray(0, n)];
    }
    return this.outputBlock;
  }

  /** The rig's latency; it changes with the graph. */
  get latencySamples(): number {
    return this.x.klirr_latency_samples();
  }

  /**
   * Replaces the rig graph with a JSON description. Returns null, or why it was refused.
   * Allocates: call from a message handler, not `process`.
   */
  setTopology(json: Utf8): Utf8 | null {
    writeText(this.x, json);
    return this.x.klirr_set_topology(json.length) === 0 ? null : readText(this.x);
  }

  /**
   * Loads a NAM model (from `prepareModel`) for rig graphs to use. Returns null, or why it was
   * refused. Allocates: call from a message handler, not `process`.
   */
  loadModel(id: Utf8, prepared: Uint8Array): Utf8 | null {
    writeText(this.x, id, prepared);
    return this.x.klirr_model_load(id.length, prepared.length) === 0 ? null : readText(this.x);
  }

  /** Sets a node's parameter; false if there is no such node or parameter. */
  setNodeParam(node: Utf8, name: Utf8, value: number): boolean {
    writeText(this.x, node, name);
    return this.x.klirr_set_node_param(node.length, name.length, value) === 1;
  }

  /** Bypasses or engages a node; false if there is no such node. */
  setNodeBypass(node: Utf8, bypass: boolean): boolean {
    writeText(this.x, node);
    return this.x.klirr_set_node_bypass(node.length, bypass ? 1 : 0) === 1;
  }

  /** Has a node do something; false if it cannot, or is bypassed. */
  nodeAction(node: Utf8, action: Utf8): boolean {
    writeText(this.x, node, action);
    return this.x.klirr_node_action(node.length, action.length) === 1;
  }

  setParam(index: number, value: number): void {
    this.x.klirr_set_param(index, value);
  }

  getParam(index: number): number {
    return this.x.klirr_get_param(index);
  }

  takeMeters(): Meters {
    const ptr = this.x.klirr_take_meters();
    if (this.meters.byteOffset !== ptr || this.meters.buffer !== this.x.memory.buffer)
      this.meters = new Float32Array(this.x.memory.buffer, ptr, METER_COUNT);
    const m = this.meters;
    return {
      inputPeak: m[0] ?? 0,
      outputPeak: m[1] ?? 0,
      gateOpen: m[2] === 1,
      limiterDb: m[3] ?? 0,
      pitchHz: m[4] ?? 0,
      pitchClarity: m[5] ?? 0,
      beat: m[6] ?? 0,
    };
  }

  /** What analyzer nodes heard since the last call, and the state of loopers and
   * sample players, for `parseTaps`; null if there is nothing. */
  takeTaps(): ArrayBuffer | null {
    const length = this.x.klirr_take_taps();
    if (length === 0) return null;
    const at = this.x.klirr_taps_ptr();
    return this.x.memory.buffer.slice(at, at + length);
  }

  /** Starts the metronome, changes what it plays, or stops it. */
  setMetronome(on: boolean, { bpm, beats, clicks, level }: Rhythm): void {
    this.x.klirr_set_metronome(on ? 1 : 0, bpm, beats, clicks, level);
  }

  /** Switches the tuner; `mute` silences the output while it listens. */
  setTuner(on: boolean, mute: boolean): void {
    this.x.klirr_set_tuner(on ? 1 : 0, mute ? 1 : 0);
  }

  /**
   * Loads a custom IR for the cabinets that have `key` as their `ir` setting. Allocates: call
   * from a message handler, not `process`.
   */
  loadIr(key: Utf8, samples: Float32Array, sampleRate: number): number {
    if (samples.length === 0) return 1;
    writeText(this.x, key);
    const ptr = this.x.klirr_ir_buffer(samples.length);
    // Reserving the buffer may have grown memory, so take a fresh view.
    new Float32Array(this.x.memory.buffer, ptr, samples.length).set(samples);
    return this.x.klirr_ir_load(key.length, sampleRate);
  }

  /**
   * Loads a recording for the sample players that have `key` as their `sample` setting: all of
   * the left channel, then in stereo all of the right. Returns null, or why it was refused.
   * Allocates: call from a message handler, not `process`.
   */
  loadRecording(
    key: Utf8,
    samples: Float32Array,
    channels: number,
    sampleRate: number,
  ): Utf8 | null {
    writeText(this.x, key);
    const ptr = this.x.klirr_recording_buffer(samples.length);
    // No memory is no recording: the engine says so itself.
    if (ptr !== 0) new Float32Array(this.x.memory.buffer, ptr, samples.length).set(samples);
    const code = this.x.klirr_recording_load(key.length, channels, sampleRate);
    return code === 0 ? null : readText(this.x);
  }

  reset(): void {
    this.x.klirr_reset();
  }
}

export type { KlirrExports };
