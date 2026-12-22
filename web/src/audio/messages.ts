// Messages between the main thread and the AudioWorklet (over the node's MessagePort).

import type { Rhythm } from '../metronome';
import type { Meters, Utf8 } from './dsp';
import type { ProbeResult } from './probe';

export const PROCESSOR_NAME = 'klirr';

/** A NAM model: its id, and the model as `prepareModel` makes it. */
export interface PreparedModel {
  id: Utf8;
  prepared: Uint8Array;
}

/** A recording for sample players (see `Sound`), under the key they know it by. */
export interface Recording {
  key: Utf8;
  samples: Float32Array;
  channels: number;
  sampleRate: number;
}

/** A custom IR, under the key cabinets know it by. */
export interface CustomIr {
  key: Utf8;
  samples: Float32Array;
  sampleRate: number;
}

/** Main thread → worklet. */
export type ToWorklet =
  | {
      type: 'init';
      wasm: ArrayBuffer;
      params: number[];
      inputChannel: number;
      tuner: TunerState;
      metronome: MetronomeState;
      /** The models the rig graph uses. */
      models: PreparedModel[];
      recordings: Recording[];
      irs: CustomIr[];
      /** The rig graph to run (see `FlatGraph`) as JSON; null for the default rig. */
      rig: Utf8 | null;
    }
  /** Models for the rig graphs that follow. */
  | { type: 'models'; models: PreparedModel[] }
  | { type: 'rig'; rig: Utf8 }
  | { type: 'node-params'; changes: [node: Utf8, name: Utf8, value: number][] }
  | { type: 'node-bypass'; node: Utf8; bypass: boolean }
  | { type: 'node-action'; nodes: Utf8[]; action: Utf8 }
  | { type: 'params'; changes: [index: number, value: number][] }
  | { type: 'input-channel'; channel: number }
  | ({ type: 'ir' } & CustomIr)
  | ({ type: 'recording' } & Recording)
  | { type: 'measure-latency' }
  | ({ type: 'tuner' } & TunerState)
  | ({ type: 'metronome' } & MetronomeState);

/** Whether the tuner listens, and whether it mutes the amp meanwhile. */
export interface TunerState {
  on: boolean;
  mute: boolean;
}

/** Whether the metronome runs, and what it plays. */
export interface MetronomeState {
  on: boolean;
  rhythm: Rhythm;
}

/** Worklet → main thread. */
export type FromWorklet =
  | { type: 'ready'; latencySamples: number }
  | { type: 'error'; message: string }
  | ({ type: 'meters' } & Meters)
  /** What analyzer nodes heard, and the state of loopers and sample players, for
   *  `parseTaps`. */
  | { type: 'taps'; data: ArrayBuffer }
  | { type: 'ir-result'; code: number }
  /** Whether the recording was taken: null, or why not. */
  | { type: 'recording-result'; error: Utf8 | null }
  /** Whether the rig graph was taken: null, or why not. */
  | { type: 'rig-result'; error: Utf8 | null }
  /** Instead of `ready`: the engine refused the rig graph it was to start with. */
  | { type: 'rig-refused'; error: Utf8 }
  /** The engine's latency changed, with the rig graph. */
  | { type: 'latency'; samples: number }
  | { type: 'latency-result'; result: ProbeResult };

/** How often the worklet reports meters, and what nodes have to show. */
export const METER_HZ = 30;
