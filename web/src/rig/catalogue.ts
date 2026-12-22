// The node types of the rig, as the editor sees them. Ports, ranges and defaults mirror the
// engine's catalogue (`crates/klirr-rig/src/catalogue.rs`); `catalogue.test.ts` checks them
// against the built wasm module. How each parameter looks on a node's face is in `looks`.

import {
  autoLayout,
  Catalogue,
  connect,
  emptyGraph,
  graphFromDocument,
  placeItems,
  type Config,
  type Graph,
  type GraphNode,
  type LaneSwitch,
  type NodeTypeDef,
  type ParamDef,
  type PortSpec,
  randomId,
} from '../graph';
import { CABINET_CUSTOM, CABINET_NAMES, CHANNEL_NAMES, P, spec } from '../params';
import { NAM_PREFIX, type ModelInfo } from '../models/types';
import * as fmt from '../ui/format';
import type { KnobOptions } from '../ui/knob';
import type { LooperAction } from './looper';
import { PLAYER, sampleOf, type PlayerAction } from './player';

// ── Ports ──────────────────────────────────────────────────

const channels = (c: Config) => (c.stereo === true ? 2 : 1);
const port = (id: string, dir: 'in' | 'out', label: string, ch: 1 | 2 = 1): PortSpec => ({
  id,
  dir,
  kind: 'audio',
  channels: ch,
  label,
});
const inOut = (c: Config) => [
  port('in', 'in', 'In', channels(c)),
  port('out', 'out', 'Out', channels(c)),
];
const mixInputs = (c: Config) => (typeof c.inputs === 'number' ? c.inputs : 2);

// ── Parameters ─────────────────────────────────────────────

/** A node parameter that is one of the engine's own, under the node's name for it. */
const own = (name: string, label: string, p: P, unit = ''): ParamDef => {
  const { min, max, default: dflt, stepped } = spec(p);
  return { name, label, min, max, default: dflt, unit, stepped };
};
const plain = (
  name: string,
  label: string,
  min: number,
  max: number,
  dflt: number,
  unit = '',
): ParamDef => ({ name, label, min, max, default: dflt, unit, stepped: false });
/** One of two, 0 (to start with) or 1. */
const choice = (name: string, label: string): ParamDef => ({
  ...plain(name, label, 0, 1, 0),
  stepped: true,
});

const tone = [
  own('bass_db', 'Bass', P.BassDb, 'dB'),
  own('mid_db', 'Mid', P.MidDb, 'dB'),
  own('treble_db', 'Treble', P.TrebleDb, 'dB'),
];

/** The setting of a node that can be mono or stereo. */
export const STEREO = 'stereo';
const isStereo = (c: Config) => channels(c) === 2;

export const CAB = 'cab';

/** The name of the file that a cabinet or a sample player plays, for when it is not here. */
export function fileNameOf({ config }: GraphNode): string {
  return typeof config.fileName === 'string' ? config.fileName : '';
}

/** Smallest and largest number of inputs of a mixer. */
export const MIX_INPUTS = { min: 2, max: 4 } as const;

export const RIG_TYPES: readonly NodeTypeDef[] = [
  {
    key: 'input',
    label: 'Input',
    category: 'input',
    ports: (c) => [port('out', 'out', 'Out', channels(c))],
    params: [own('trim_db', 'Trim', P.InputGainDb, 'dB')],
    defaultConfig: { stereo: false, channel: 0 },
    size: { w: 112, h: 144 },
  },
  {
    key: 'gate',
    label: 'Noise Gate',
    category: 'pedal',
    ports: inOut,
    params: [plain('threshold_db', 'Threshold', -96, -20, -60, 'dB')],
    defaultConfig: { stereo: false },
    size: { w: 128, h: 176 },
  },
  {
    key: 'compressor',
    label: 'Compressor',
    category: 'pedal',
    ports: inOut,
    params: [
      plain('sustain', 'Sustain', 0, 1, 0.5),
      plain('attack_ms', 'Attack', 1, 50, 5, 'ms'),
      plain('mix', 'Mix', 0, 1, 1),
      plain('level_db', 'Level', -24, 24, 0, 'dB'),
    ],
    defaultConfig: { stereo: false },
    size: { w: 288, h: 176 },
  },
  {
    key: 'overdrive',
    label: 'Overdrive',
    category: 'pedal',
    ports: () => inOut({}),
    params: [
      plain('drive', 'Drive', 0, 1, 0.5),
      plain('tone', 'Tone', 0, 1, 0.5),
      plain('level_db', 'Level', -24, 24, 0, 'dB'),
    ],
    defaultConfig: {},
    size: { w: 224, h: 176 },
  },
  {
    key: 'fuzz',
    label: 'Fuzz',
    category: 'pedal',
    ports: () => inOut({}),
    params: [
      plain('fuzz', 'Fuzz', 0, 1, 0.5),
      plain('tone', 'Tone', 0, 1, 0.5),
      plain('level_db', 'Level', -24, 24, 0, 'dB'),
    ],
    defaultConfig: {},
    size: { w: 224, h: 176 },
  },
  {
    key: 'amp',
    label: 'Amp',
    category: 'amp',
    ports: () => inOut({}),
    params: [
      own('channel', 'Channel', P.Channel),
      own('gain', 'Gain', P.Gain),
      ...tone,
      own('master_db', 'Master', P.MasterDb, 'dB'),
    ],
    defaultConfig: {},
    size: { w: 336, h: 176 },
  },
  {
    key: CAB,
    label: 'Cabinet',
    category: 'cab',
    ports: () => inOut({}),
    params: [own('cabinet', 'Cabinet', P.Cabinet)],
    // The impulse response, for when `cabinet` is the custom one.
    defaultConfig: { ir: '', fileName: '' },
    editorOnly: ['fileName'],
    size: { w: 160, h: 176 },
  },
  {
    key: 'chorus',
    label: 'Chorus',
    category: 'pedal',
    ports: inOut,
    params: [
      plain('rate_hz', 'Rate', 0.1, 10, 0.8, 'Hz'),
      plain('depth', 'Depth', 0, 1, 0.5),
      plain('mix', 'Mix', 0, 1, 0.5),
    ],
    defaultConfig: { stereo: false },
    newConfig: { stereo: true },
    size: { w: 224, h: 176 },
  },
  {
    key: 'phaser',
    label: 'Phaser',
    category: 'pedal',
    ports: inOut,
    params: [
      plain('rate_hz', 'Rate', 0.05, 8, 0.4, 'Hz'),
      plain('depth', 'Depth', 0, 1, 0.7),
      plain('feedback', 'Feedback', 0, 1, 0.3),
      plain('mix', 'Mix', 0, 1, 0.5),
    ],
    defaultConfig: { stereo: false },
    size: { w: 288, h: 176 },
  },
  {
    key: 'tremolo',
    label: 'Tremolo',
    category: 'pedal',
    ports: inOut,
    params: [
      plain('rate_hz', 'Rate', 0.5, 15, 5, 'Hz'),
      plain('depth', 'Depth', 0, 1, 0.5),
      choice('wave', 'Wave'),
      { ...choice('auto_pan', 'Sides'), when: isStereo },
    ],
    defaultConfig: { stereo: false },
    size: (c) => ({ w: 192, h: isStereo(c) ? 240 : 208 }),
  },
  {
    key: 'delay',
    label: 'Delay',
    category: 'pedal',
    ports: inOut,
    params: [
      own('time_ms', 'Time', P.DelayTimeMs, 'ms'),
      own('feedback', 'Feedback', P.DelayFeedback),
      plain('mix', 'Mix', 0, 1, 0.35),
      { ...choice('ping_pong', 'Echoes'), when: isStereo },
    ],
    defaultConfig: { stereo: false },
    newConfig: { stereo: true },
    size: (c) => ({ w: 224, h: isStereo(c) ? 208 : 176 }),
  },
  {
    key: 'reverb',
    label: 'Reverb',
    category: 'pedal',
    ports: inOut,
    params: [
      own('size', 'Size', P.ReverbSize),
      own('damping', 'Damp', P.ReverbDamping),
      plain('mix', 'Mix', 0, 1, 0.3),
    ],
    defaultConfig: { stereo: false },
    newConfig: { stereo: true },
    size: { w: 224, h: 176 },
  },
  {
    key: 'eq',
    label: 'EQ',
    category: 'pedal',
    ports: inOut,
    params: tone,
    defaultConfig: { stereo: false },
    size: { w: 224, h: 176 },
  },
  {
    key: 'looper',
    label: 'Looper',
    category: 'pedal',
    ports: inOut,
    params: [plain('level_db', 'Level', -60, 12, 0, 'dB')],
    actions: ['press', 'stop', 'undo', 'clear'] satisfies LooperAction[],
    holdsSound: true,
    defaultConfig: { stereo: false },
    size: { w: 208, h: 208 },
  },
  {
    key: PLAYER,
    label: 'Sample Player',
    category: 'pedal',
    ports: inOut,
    params: [
      plain('level_db', 'Level', -60, 12, 0, 'dB'),
      { ...plain('loop', 'At the end', 0, 1, 1), stepped: true },
    ],
    actions: ['play', 'stop'] satisfies PlayerAction[],
    holdsSound: true,
    defaultConfig: { stereo: false, sample: '', fileName: '' },
    editorOnly: ['fileName'],
    size: { w: 208, h: 240 },
  },
  {
    key: 'split',
    label: 'A/B-Y',
    category: 'utility',
    ports: (c) => [
      port('in', 'in', 'In', channels(c)),
      port('out_a', 'out', 'A', channels(c)),
      port('out_b', 'out', 'B', channels(c)),
    ],
    params: [{ ...plain('mode', 'Mode', 0, 2, 2), stepped: true }],
    defaultConfig: { stereo: false },
    size: { w: 176, h: 112 },
  },
  {
    key: 'mix',
    label: 'Mixer',
    category: 'utility',
    ports: (c) => [
      ...Array.from({ length: mixInputs(c) }, (_, i) =>
        port(i === 0 ? 'in' : `in${String(i + 1)}`, 'in', String(i + 1), channels(c)),
      ),
      port('out', 'out', 'Out', channels(c)),
    ],
    params: [
      ...Array.from({ length: MIX_INPUTS.max }, (_, i) => ({
        ...plain(
          i === 0 ? 'in_db' : `in${String(i + 1)}_db`,
          `In ${String(i + 1)}`,
          -60,
          12,
          0,
          'dB',
        ),
        when: (c: Config) => i < mixInputs(c),
      })),
      ...Array.from({ length: MIX_INPUTS.max }, (_, i) => ({
        ...plain(i === 0 ? 'pan' : `pan${String(i + 1)}`, `Pan ${String(i + 1)}`, -1, 1, 0),
        when: (c: Config) => isStereo(c) && i < mixInputs(c),
      })),
    ],
    defaultConfig: { stereo: false, inputs: 2 },
    newConfig: { stereo: true },
    size: (c) =>
      isStereo(c)
        ? // A row of levels, and one of pans.
          { w: 48 + 64 * mixInputs(c), h: 240 }
        : { w: 176, h: mixInputs(c) > 2 ? 240 : 144 },
  },
  // The jacks of these two are named as on the A/B-Y and the mixer, so that cables stay in
  // when one is switched for the other.
  {
    key: 'lr_split',
    label: 'Left/Right Split',
    category: 'utility',
    ports: () => [port('in', 'in', 'In', 2), port('out_a', 'out', 'L'), port('out_b', 'out', 'R')],
    params: [],
    defaultConfig: {},
    size: { w: 176, h: 112 },
  },
  {
    key: 'lr_join',
    label: 'Left/Right Join',
    category: 'utility',
    ports: () => [port('in', 'in', 'L'), port('in2', 'in', 'R'), port('out', 'out', 'Out', 2)],
    params: [],
    defaultConfig: {},
    size: { w: 176, h: 112 },
  },
  {
    key: 'level',
    label: 'Level',
    category: 'analyzer',
    ports: inOut,
    params: [],
    defaultConfig: { stereo: false },
    followsSignal: STEREO,
    size: { w: 240, h: 192 },
  },
  {
    key: 'spectrum',
    label: 'Spectrum',
    category: 'analyzer',
    ports: inOut,
    params: [],
    defaultConfig: { stereo: false },
    followsSignal: STEREO,
    size: { w: 336, h: 224 },
  },
  {
    key: 'stereo',
    label: 'Stereo',
    category: 'analyzer',
    ports: inOut,
    params: [],
    defaultConfig: { stereo: false },
    followsSignal: STEREO,
    size: { w: 304, h: 224 },
  },
  {
    key: 'compare',
    label: 'Compare',
    category: 'analyzer',
    ports: (c) => [
      port('in', 'in', 'A', channels(c)),
      port('in2', 'in', 'B', channels(c)),
      port('out', 'out', 'Out', channels(c)),
    ],
    params: [],
    defaultConfig: { stereo: false },
    followsSignal: STEREO,
    size: { w: 384, h: 240 },
  },
  {
    key: 'oscilloscope',
    label: 'Oscilloscope',
    category: 'analyzer',
    ports: inOut,
    params: [],
    defaultConfig: { stereo: false },
    followsSignal: STEREO,
    size: { w: 336, h: 224 },
  },
  {
    key: 'output',
    label: 'Output',
    category: 'output',
    // Always stereo: a mono cable plays on both sides.
    ports: () => [port('in', 'in', 'In', 2)],
    params: [plain('level_db', 'Level', -60, 12, 0, 'dB')],
    defaultConfig: { channel: 0 },
    size: { w: 112, h: 144 },
  },
];

/** An A/B-Y in front of the lane, and a mixer behind it. */
const LANE_SWITCH: LaneSwitch = {
  split: {
    type: 'split',
    input: 'in',
    lane: 'out_a',
    past: 'out_b',
    params: (on) => ({ mode: on ? 0 : 1 }),
  },
  join: { type: 'mix', lane: 'in', past: 'in2', output: 'out' },
  config: (stereo) => ({ [STEREO]: stereo }),
};

export function rigCatalogue(): Catalogue {
  return new Catalogue(RIG_TYPES, LANE_SWITCH);
}

/** The node type of a NAM model: a pedal if the file says it is one, else an amp. */
export function namType(model: ModelInfo): NodeTypeDef {
  return {
    key: NAM_PREFIX + model.id,
    label: model.name,
    category: model.gearType === 'pedal' ? 'pedal' : 'amp',
    ports: () => inOut({}),
    params: [
      plain('input_db', 'Input', -24, 24, 0, 'dB'),
      plain('output_db', 'Output', -24, 24, 0, 'dB'),
    ],
    defaultConfig: {},
    fixedConfig: { name: model.name },
    size: { w: 192, h: 176 },
  };
}

/** Whether a node plays a NAM model. */
export function isNam(type: string): boolean {
  return type.startsWith(NAM_PREFIX);
}

/** What a node is called, also if its type is missing. */
export function nameOf(cat: Catalogue, node: GraphNode): string {
  const { name } = node.config;
  const own = isNam(node.type) && typeof name === 'string' && name !== '' ? name : node.type;
  return cat.get(node.type)?.label ?? own;
}

/** Why a node whose type is missing cannot play. */
export function missingNote(type: string): string {
  return isNam(type) ? 'This NAM model is not here' : 'Not available here';
}

// ── Looks ──────────────────────────────────────────────────

/** How a parameter is shown: as a knob, or as a choice between named positions. */
export type Look =
  | ({
      kind: 'knob';
      /** What a value is multiplied by to show it, if it is not shown as it is. */
      scale?: number;
    } & Pick<KnobOptions, 'format' | 'color' | 'taper' | 'bipolar'>)
  | { kind: 'buttons' | 'menu'; names: readonly string[] };

/** Shown from 0 to 10, as on an amp. */
const dial = { kind: 'knob', format: fmt.dial, scale: 10 } as const;
const pan: Look = { kind: 'knob', format: fmt.pan, scale: 100, bipolar: true };
const bipolarDb = { kind: 'knob', format: fmt.db, bipolar: true } as const;

const LOOKS: Readonly<Record<string, Look>> = {
  'input.trim_db': bipolarDb,
  'gate.threshold_db': { kind: 'knob', format: fmt.gate, color: 'red' },
  'compressor.sustain': { ...dial, color: 'red' },
  'compressor.attack_ms': { kind: 'knob', format: fmt.time, color: 'red', taper: 'log' },
  'compressor.mix': { ...dial, color: 'red' },
  'compressor.level_db': { ...bipolarDb, color: 'red' },
  'overdrive.drive': { ...dial, color: 'green' },
  'overdrive.tone': { ...dial, color: 'green' },
  'overdrive.level_db': { ...bipolarDb, color: 'green' },
  'fuzz.fuzz': { ...dial, color: 'red' },
  'fuzz.tone': { ...dial, color: 'red' },
  'fuzz.level_db': { ...bipolarDb, color: 'red' },
  'amp.channel': { kind: 'buttons', names: CHANNEL_NAMES },
  'amp.gain': dial,
  'amp.master_db': { kind: 'knob', format: fmt.level },
  'amp.bass_db': bipolarDb,
  'amp.mid_db': bipolarDb,
  'amp.treble_db': bipolarDb,
  'cab.cabinet': { kind: 'menu', names: CABINET_NAMES },
  'chorus.rate_hz': { kind: 'knob', format: fmt.rate, color: 'blue', taper: 'log' },
  'chorus.depth': { ...dial, color: 'blue' },
  'chorus.mix': { ...dial, color: 'blue' },
  'phaser.rate_hz': { kind: 'knob', format: fmt.rate, taper: 'log' },
  'phaser.depth': dial,
  'phaser.feedback': dial,
  'phaser.mix': dial,
  'tremolo.rate_hz': { kind: 'knob', format: fmt.rate, taper: 'log' },
  'tremolo.depth': dial,
  'tremolo.wave': { kind: 'buttons', names: ['Sine', 'Square'] },
  'tremolo.auto_pan': { kind: 'buttons', names: ['Together', 'Auto-pan'] },
  'delay.time_ms': { kind: 'knob', format: fmt.time, color: 'blue', taper: 'log' },
  'delay.feedback': { ...dial, color: 'blue' },
  'delay.mix': { ...dial, color: 'blue' },
  'reverb.size': { ...dial, color: 'green' },
  'reverb.damping': { ...dial, color: 'green' },
  'reverb.mix': { ...dial, color: 'green' },
  'looper.level_db': { kind: 'knob', format: fmt.level, color: 'red' },
  'player.level_db': { kind: 'knob', format: fmt.level, color: 'blue' },
  'player.loop': { kind: 'buttons', names: ['Once', 'Loop'] },
  'eq.bass_db': bipolarDb,
  'eq.mid_db': bipolarDb,
  'eq.treble_db': bipolarDb,
  'nam.input_db': bipolarDb,
  'nam.output_db': bipolarDb,
  'delay.ping_pong': { kind: 'buttons', names: ['Side by side', 'Ping-pong'] },
  'mix.pan': pan,
  'mix.pan2': pan,
  'mix.pan3': pan,
  'mix.pan4': pan,
  'split.mode': { kind: 'buttons', names: ['A', 'B', 'A+B'] },
};

export function lookOf(type: string, param: ParamDef): Look {
  const key = isNam(type) ? 'nam' : type;
  return LOOKS[`${key}.${param.name}`] ?? { kind: 'knob', format: fmt.level };
}

/**
 * Whether the footswitch makes sense: a device, a splitter or a mixer has none. An analyzer's does
 * not change the sound, but freezes the picture.
 */
export function canBypass(def: NodeTypeDef): boolean {
  return ['amp', 'cab', 'pedal', 'analyzer'].includes(def.category);
}

/**
 * Whether the user chooses between mono and stereo. Not for an input: the guitar is mono. Nor for
 * an analyzer, which goes by its cable.
 */
export function canBeStereo(def: NodeTypeDef): boolean {
  return STEREO in def.defaultConfig && def.category !== 'input' && !def.followsSignal;
}

/** What each node does and when to use it, in one line for the Add menu, whose search reads it. */
export const NODE_ABOUT: Readonly<Record<string, string>> = {
  input: 'Where your guitar comes into the rig. Trim makes it louder or quieter.',
  gate: 'Silences hum and hiss while you are not playing. Put it before the amp.',
  compressor: 'Evens out loud and soft notes and lets them ring longer. Good for clean and lead.',
  overdrive: 'Warm, crunchy distortion that brings out the mids. Pushes the amp behind it harder.',
  fuzz: 'Thick, buzzing distortion for riffs and leads. Put it early, before the amp.',
  amp: 'The amp that comes with Klirr: clean, crunch or high gain. Put a cabinet after it.',
  cab: 'The speaker in front of a microphone. Without one, an amp sounds harsh and fizzy.',
  chorus: 'Adds a wavering copy, like two guitars at once. Makes clean sounds wide and shimmering.',
  phaser: 'A slow swirl that sweeps through the sound. Good on clean chords and on fuzz.',
  tremolo: 'Makes the volume pulse. In stereo it can also move the sound from side to side.',
  delay: 'Echoes that repeat what you play. Mostly used after the cabinet.',
  reverb: 'Puts the guitar into a room, from small to huge. Mostly used near the end.',
  eq: 'More or less bass, mid and treble, anywhere in the rig.',
  looper: 'Records a phrase and plays it over and over, so you can play along with yourself.',
  [PLAYER]:
    'Plays a riff or a sound file as if it were your guitar, or a backing track to play to.',
  split: 'One cable in, two out: switch between two sounds, or play both at once.',
  mix: 'Brings two to four cables together, each with its own level.',
  lr_split: 'Takes a stereo cable apart, so that left and right can go through different things.',
  lr_join: 'Makes one stereo cable of two: one is heard on the left, the other on the right.',
  level: 'Shows how loud the sound is here. Compare it with a pedal on and off.',
  spectrum: 'Shows how much bass, mid and treble there is, and if there is mains hum.',
  stereo: 'Shows how wide the sound is, and if one side is louder than the other.',
  compare: 'Shows how two cables differ, such as the sound before and after a pedal.',
  oscilloscope: 'Shows the shape of the sound wave, and how distortion flattens it.',
  output: 'Where the sound leaves for your speakers or headphones, at the level you set.',
};

/** What an analyzer shows, or what else there is to know of a node, for the inspector. */
export const NODE_NOTES: Readonly<Record<string, string>> = {
  [CAB]:
    'Besides the two built-in cabinets it plays any that you have an impulse response of: a short .wav recording of a speaker and microphone. Choose "Add a file…" in its menu, or drop one on the rig: it stays in your library.',
  looper:
    'The footswitch records, then plays the loop, then adds to it and plays by turns. A loop is at most a minute long, and is not saved: it is gone when the audio stops or the node is deleted.',
  player:
    'Plays a riff or a sound file along with whatever comes in: from the start of the rig, as if it were your guitar. Load a file, or drop one on the rig: it stays in your library. Players with parts of the same piece (the four of Nordlicht) start and stop together; bypass one to leave it out.',
  level:
    'The last 10 seconds in dB: peaks (filled) and the average (line). Over 0 dB is fine here: only the final output is limited.',
  spectrum:
    'How strong each frequency is; the grey line holds the peaks. Point at the graph to read it.',
  stereo:
    'Left against right. A signal that is the same on both sides is an upright line, one on one side only leans to that side, and one that cancels out in mono lies flat.',
  compare:
    'A, which plays on, against B, which is not heard from here: split a cable with an A/B-Y to get both. Point at the graph to read it. If A is flipped, A and B cancel each other when they are mixed.',
  oscilloscope:
    'The shape of the wave, a few at a time. The more an amp distorts, the flatter its tops are cut off.',
};

// ── The default rig ────────────────────────────────────────

/** The default rig's nodes, as in the engine: id (and type), and where its knobs come from. */
const DEFAULT_CHAIN: readonly { id: string; params: Readonly<Record<string, P>> }[] = [
  { id: 'input', params: { trim_db: P.InputGainDb } },
  { id: 'player', params: {} },
  { id: 'gate', params: { threshold_db: P.GateThresholdDb } },
  {
    id: 'amp',
    params: {
      channel: P.Channel,
      gain: P.Gain,
      bass_db: P.BassDb,
      mid_db: P.MidDb,
      treble_db: P.TrebleDb,
      master_db: P.MasterDb,
    },
  },
  { id: 'cab', params: { cabinet: P.Cabinet } },
  {
    id: 'delay',
    params: { time_ms: P.DelayTimeMs, feedback: P.DelayFeedback, mix: P.DelayMix },
  },
  { id: 'reverb', params: { size: P.ReverbSize, damping: P.ReverbDamping, mix: P.ReverbMix } },
  { id: 'output', params: {} },
];

/** Where the default rig goes on to its second row, to fit the canvas at full size. */
const SECOND_ROW = 5;

/**
 * The amp as it was before there were rigs: the default chain, with every knob where
 * `params` (by engine parameter) has it.
 */
export function defaultRig(cat: Catalogue, params: readonly number[]): Graph {
  let g: Graph = emptyGraph();
  for (const { id, params: from } of DEFAULT_CHAIN) {
    const values = Object.fromEntries(
      Object.entries(from).map(([name, p]) => [name, params[p] ?? spec(p).default]),
    );
    const node: GraphNode = {
      id,
      type: id,
      lane: null,
      x: 0,
      y: 0,
      params: values,
      config: {},
      bypass: false,
    };
    g = { ...g, nodes: { ...g.nodes, [id]: node } };
  }
  // Fills in the config and the parameters the old amp had no knob for.
  g = graphFromDocument({ nodes: Object.values(g.nodes) }, cat);
  const ids = DEFAULT_CHAIN.map((n) => n.id);
  // Each row is laid out as a chain of its own; the chains end up below each other.
  const wire = (i: number) => {
    const r = connect(
      g,
      cat,
      randomId,
      { id: ids[i - 1] ?? '', port: 'out' },
      { id: ids[i] ?? '', port: 'in' },
    );
    if (r.ok) g = r.graph;
  };
  ids.forEach((id, i) => {
    const n = g.nodes[id];
    if (n && i >= SECOND_ROW) g = { ...g, nodes: { ...g.nodes, [id]: { ...n, y: 1000 } } };
    if (i > 0 && i !== SECOND_ROW) wire(i);
  });
  g = placeItems(g, autoLayout(g, cat).nodes);
  wire(SECOND_ROW);
  return g;
}

/** The key of the impulse response that a cabinet plays: '' if it says none, null if it plays none. */
export function irOf(n: Pick<GraphNode, 'type' | 'params' | 'config'>): string | null {
  if (n.type !== CAB || n.params.cabinet !== CABINET_CUSTOM) return null;
  return typeof n.config.ir === 'string' ? n.config.ir : '';
}

/** Whether a cabinet of `g` plays an impulse response that is not there (see `has`). */
export function usesLostIr(g: Graph, has: (key: string) => boolean): boolean {
  return Object.values(g.nodes).some((n) => {
    const ir = irOf(n);
    return ir !== null && !has(ir);
  });
}

/**
 * Rigs from before there was a library do not say which impulse response a cabinet played: it
 * goes back to the default.
 */
export function withoutUnnamedIr(g: Graph): Graph {
  const nodes = { ...g.nodes };
  for (const n of Object.values(nodes)) {
    if (irOf(n) === '') {
      nodes[n.id] = { ...n, params: { ...n.params, cabinet: spec(P.Cabinet).default } };
    }
  }
  return { ...g, nodes };
}

/** Whether a sample player of `g` plays something that is not there (see `has`). */
export function usesLostSample(g: Graph, has: (key: string) => boolean): boolean {
  return Object.values(g.nodes).some((n) => n.type === PLAYER && !has(sampleOf(n)));
}
