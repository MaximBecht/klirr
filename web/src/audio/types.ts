// What the UI needs from an audio engine. Two implement it: `AudioEngine` (the browser:
// Web Audio and the wasm engine in an AudioWorklet) and `NativeEngine` (the desktop app:
// the native audio host, over Tauri's IPC).

import type { FlatGraph } from '../graph';
import type { Rhythm } from '../metronome';
import type { Sound } from '../samples/sound';
import type { Meters } from './dsp';
import type { Measurement } from './probe';
import type { Tap } from './taps';

export type { Meters, Measurement, Tap };

export type EngineState = 'stopped' | 'starting' | 'running';

export interface DeviceInfo {
  /** What `StartOptions` takes to open the device. */
  id: string;
  /** A name to show. */
  label: string;
  /** Channels it delivers, or null where unknown. */
  channels: number | null;
  /** Whether it is the system's default device. */
  isDefault: boolean;
}

export interface Devices {
  inputs: DeviceInfo[];
  outputs: DeviceInfo[];
}

export interface StartOptions {
  /** Audio host (desktop only); empty for the default. */
  host: string;
  /** Empty for the default device. */
  inputDeviceId: string;
  outputDeviceId: string;
  inputChannel: number;
  /** Buffer size to ask the driver for, in frames (desktop only); null for its own. */
  buffer: number | null;
  /**
   * Sample rate to ask for, in Hz (desktop only, where the rate is Klirr's to choose); null
   * for the device's own.
   */
  rate: number | null;
  /**
   * Whether to open the input. Without one, only sample players are heard, and the browser need
   * not ask for the microphone; `setInputDevice` opens it later. The desktop app always does.
   */
  input: boolean;
  params: number[];
}

/** Latency as the browser or the audio driver reports it, in ms. */
export interface LatencyEstimate {
  /** Input side, or null where it is not reported (Firefox, Safari). */
  inputMs: number | null;
  /** Output side. */
  outputMs: number;
  /** The engine itself (oversampling filters + cabinet convolution). */
  engineMs: number;
  totalMs: number;
}

export interface Dropouts {
  /** Times the audio fell behind for good since audio started. */
  count: number;
  /** Latency those dropouts added, in ms. */
  addedMs: number;
}

export interface AmpEngine {
  onMeters: (m: Meters) => void;
  /**
   * Called with what the rig's analyzer nodes heard, and the state of its loopers and sample
   * players, about 30 times a second.
   */
  onTaps: (taps: Tap[]) => void;
  onStateChange: (s: EngineState) => void;
  /** Called when a device stops while running (unplugged, permission revoked). */
  onDeviceLost: (message: string) => void;

  readonly running: boolean;
  /** Whether the input is open: see `StartOptions.input`. */
  readonly hasInput: boolean;
  /** Whether the output device can be chosen. */
  readonly canChooseOutput: boolean;
  /** Whether device names only appear once audio input has been allowed. */
  readonly labelsNeedPermission: boolean;
  /** Who reports the latency estimate, for the UI ("the browser"). */
  readonly estimateSource: string;

  /** Lists devices; `host` is the audio host (desktop only). */
  listDevices(host: string): Promise<Devices>;
  /** Calls `onChange` when devices may have come or gone. */
  watchDevices(onChange: () => void): void;

  /** Must be called from a user gesture (click), so the browser lets audio start. */
  start(opts: StartOptions): Promise<void>;
  stop(): Promise<void>;
  /**
   * Buffer sizes while running: the frames per cycle of input and output (the ASIO buffer
   * size, the WASAPI period). Null when not running or not known (the browser).
   */
  bufferFrames(): { input: number | null; output: number | null } | null;

  /** Queues a parameter change; changes are sent together every few milliseconds. */
  setParam(index: number, value: number): void;
  /**
   * Runs this rig graph in place of the one before (at first, the default rig), now and on
   * every start. The sound dips for about 10 ms around the change. Rejects if the engine
   * refuses the graph; the one before plays on.
   */
  setRig(rig: FlatGraph): Promise<void>;
  /** Changes a node of the rig set last; parameter changes are sent together, as above. */
  setNodeParam(node: string, name: string, value: number): void;
  setNodeBypass(node: string, bypass: boolean): void;
  /**
   * Has nodes of the rig do something (a looper's footswitch, say), if audio runs: all of them at
   * the same time.
   */
  nodeAction(nodes: readonly string[], action: string): void;

  /**
   * These switch while running (the desktop app restarts the audio to do it). A new input
   * comes with the channel to use on it.
   */
  setInputDevice(deviceId: string, channel: number): Promise<void>;
  setOutputDevice(deviceId: string): Promise<void>;
  setInputChannel(channel: number): Promise<void>;
  /** Number of channels the current input delivers. */
  inputChannelCount(): number;

  /** The sample rate audio runs at; null when not running. */
  sampleRate(): number | null;
  /** Cheap enough to poll; null when not running. */
  latencyEstimate(): LatencyEstimate | null;
  /** Null when not running. */
  dropouts(): Dropouts | null;
  /** Loopback measurement: one to three seconds. */
  measureLatency(): Promise<Measurement>;
  /**
   * Fades a quiet 440 Hz test tone in, in place of the amp, or out again. Only while
   * running; it is off after every start.
   */
  setTestTone(on: boolean): void;

  /**
   * Switches the tuner: it listens to the input and reports what it hears with the meters
   * (`pitchHz`); with `mute`, the amp is silent meanwhile. Kept across starts until it is
   * switched off.
   */
  setTuner(on: boolean, mute: boolean): void;

  /**
   * Starts the metronome at the first beat of a bar, changes what it plays, or stops it. Where in
   * the bar it is comes with the meters (`beat`). Kept across starts until it is stopped.
   */
  setMetronome(on: boolean, rhythm: Rhythm): void;

  /**
   * Decodes an impulse response (any format the webview decodes, normally WAV) and loads it for
   * the cabinets whose `ir` setting is `key` (empty in the default rig). Resolves once the engine accepted it, or when audio is not running, once it is checked
   * (it is loaded on the next start).
   */
  loadIr(key: string, bytes: ArrayBuffer): Promise<void>;

  /**
   * Loads a recording for the sample players whose `sample` setting is `key`, now and on every
   * start. They stop, if they were playing the one it had before.
   */
  loadRecording(key: string, sound: Sound): Promise<void>;

  /** A message for the user explaining an error from this engine. */
  describeError(err: unknown): string;
}
