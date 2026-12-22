// What comes with Klirr for the rig canvas besides its nodes: lanes that are tuned and ready to
// play, and rigs made of them: one sound each to start from, and one that shows what can be done. They are written down as nodes, settings
// and cables only; where everything goes on the canvas is worked out.

import type { BuiltIn } from '../assets/library';
import {
  autoLayout,
  copyItems,
  followSignals,
  GRID,
  itemRect,
  moveItems,
  graphFromDocument,
  graphToDocument,
  placeItems,
  setCollapsed,
  snippetToRaw,
  type Cable,
  type Catalogue,
  type Channels,
  type Config,
  type End,
  type Graph,
  type GraphDocument,
  type GraphNode,
  type Lane,
} from '../graph';

export interface BuiltInLane extends BuiltIn {
  /** As a saved lane is stored. */
  lane: object;
}

export interface BuiltInRig extends BuiltIn {
  /** The kind of sound it has, in a word or two. */
  style: string;
  /** As a rig preset is stored. */
  rig: GraphDocument;
}

interface Part {
  type: string;
  params?: Readonly<Record<string, number>>;
  config?: Config;
}

/**
 * Nodes by id, and the cables between them: each entry is a chain of ids. A jack that is not the
 * node's `out` or `in` is named: `split:out_a`, `mix:in2`.
 */
interface Patch {
  nodes: Readonly<Record<string, Part>>;
  chains: readonly (readonly string[])[];
}

/** In the chains of a lane, its own jacks are `<` (the way in) and `>` (the way out). */
interface LanePlan extends BuiltIn, Patch {
  input: Channels;
  output: Channels;
}

const [CLEAN, CRUNCH, HIGH_GAIN] = [0, 1, 2];
const [COMBO, STACK] = [1, 2];
const STEREO = { stereo: true };

export const LANES: readonly LanePlan[] = [
  {
    key: 'wide-rhythm',
    name: 'Wide Rhythm',
    about:
      'One guitar through two amps, a high-gain stack on the left and a crunchy combo on the right',
    input: 1,
    output: 2,
    nodes: {
      gate: { type: 'gate', params: { threshold_db: -58 } },
      boost: { type: 'overdrive', params: { drive: 0.15, tone: 0.6, level_db: 5 } },
      split: { type: 'split' },
      stack: {
        type: 'amp',
        params: {
          channel: HIGH_GAIN,
          gain: 0.45,
          bass_db: 1,
          mid_db: 1,
          treble_db: 1,
          master_db: -10,
        },
      },
      stackCab: { type: 'cab', params: { cabinet: STACK } },
      scoop: { type: 'eq', params: { bass_db: 2, mid_db: -2, treble_db: 1 } },
      combo: {
        type: 'amp',
        params: {
          channel: CRUNCH,
          gain: 0.7,
          bass_db: -1,
          mid_db: 2,
          treble_db: 2,
          master_db: -11,
        },
      },
      comboCab: { type: 'cab', params: { cabinet: COMBO } },
      // Only the copy: as if it were played a second time.
      double: { type: 'chorus', params: { rate_hz: 0.25, depth: 0.2, mix: 1 } },
      join: { type: 'lr_join' },
    },
    chains: [
      ['<', 'gate', 'boost', 'split'],
      ['split:out_a', 'stack', 'stackCab', 'scoop', 'join'],
      ['split:out_b', 'combo', 'comboCab', 'double', 'join:in2'],
      ['join', '>'],
    ],
  },
  {
    key: 'singing-lead',
    name: 'Singing Lead',
    about: 'A lead that sustains, with echoes from side to side (dotted eighths at 120 bpm)',
    input: 1,
    output: 2,
    nodes: {
      gate: { type: 'gate', params: { threshold_db: -62 } },
      sustain: { type: 'compressor', params: { sustain: 0.5, attack_ms: 8, mix: 1, level_db: 0 } },
      drive: { type: 'overdrive', params: { drive: 0.4, tone: 0.65, level_db: 3 } },
      amp: {
        type: 'amp',
        params: {
          channel: HIGH_GAIN,
          gain: 0.4,
          bass_db: -1,
          mid_db: 4,
          treble_db: 2,
          master_db: -15,
        },
      },
      cab: { type: 'cab', params: { cabinet: STACK } },
      delay: {
        type: 'delay',
        config: STEREO,
        params: { time_ms: 375, feedback: 0.35, mix: 0.3, ping_pong: 1 },
      },
      reverb: { type: 'reverb', config: STEREO, params: { size: 0.6, damping: 0.5, mix: 0.18 } },
    },
    chains: [['<', 'gate', 'sustain', 'drive', 'amp', 'cab', 'delay', 'reverb', '>']],
  },
  {
    key: 'swirling-fuzz',
    name: 'Swirling Fuzz',
    about: 'A fuzz into a crunchy combo, with a slow phaser: a second voice beside a smoother lead',
    input: 1,
    output: 2,
    nodes: {
      gate: { type: 'gate', params: { threshold_db: -60 } },
      fuzz: { type: 'fuzz', params: { fuzz: 0.4, tone: 0.55, level_db: 0 } },
      amp: {
        type: 'amp',
        params: {
          channel: CRUNCH,
          gain: 0.35,
          bass_db: -2,
          mid_db: 4,
          treble_db: 0,
          master_db: -4,
        },
      },
      cab: { type: 'cab', params: { cabinet: COMBO } },
      phaser: {
        type: 'phaser',
        config: STEREO,
        params: { rate_hz: 0.25, depth: 0.7, feedback: 0.3, mix: 0.4 },
      },
      delay: {
        type: 'delay',
        config: STEREO,
        params: { time_ms: 500, feedback: 0.25, mix: 0.2, ping_pong: 1 },
      },
    },
    chains: [['<', 'gate', 'fuzz', 'amp', 'cab', 'phaser', 'delay', '>']],
  },
  {
    key: 'glass-clean',
    name: 'Glass Clean',
    about: 'A compressed clean amp with a wide chorus, drifting slowly from side to side',
    input: 1,
    output: 2,
    nodes: {
      comp: { type: 'compressor', params: { sustain: 0.75, attack_ms: 1, mix: 1, level_db: 0 } },
      amp: {
        type: 'amp',
        params: {
          channel: CLEAN,
          gain: 0.75,
          bass_db: -5,
          mid_db: -1,
          treble_db: 6,
          master_db: -1,
        },
      },
      cab: { type: 'cab', params: { cabinet: COMBO } },
      chorus: { type: 'chorus', config: STEREO, params: { rate_hz: 0.6, depth: 0.5, mix: 0.45 } },
      pan: {
        type: 'tremolo',
        config: STEREO,
        params: { rate_hz: 0.5, depth: 0.4, wave: 0, auto_pan: 1 },
      },
      reverb: { type: 'reverb', config: STEREO, params: { size: 0.65, damping: 0.35, mix: 0.25 } },
    },
    chains: [['<', 'comp', 'amp', 'cab', 'chorus', 'pan', 'reverb', '>']],
  },
  {
    key: 'open-space',
    name: 'Open Space',
    about: 'A big room behind the sound, which itself stays as it is: put it after a mixer',
    input: 2,
    output: 2,
    nodes: {
      split: { type: 'split', config: STEREO },
      filter: { type: 'eq', config: STEREO, params: { bass_db: -10, mid_db: 0, treble_db: -4 } },
      delay: {
        type: 'delay',
        config: STEREO,
        params: { time_ms: 750, feedback: 0.4, mix: 0.5, ping_pong: 1 },
      },
      reverb: { type: 'reverb', config: STEREO, params: { size: 0.85, damping: 0.4, mix: 0.8 } },
      mix: { type: 'mix', config: { ...STEREO, inputs: 2 }, params: { in_db: 0, in2_db: -16 } },
    },
    chains: [
      ['<', 'split'],
      ['split:out_a', 'mix'],
      ['split:out_b', 'filter', 'delay', 'reverb', 'mix:in2'],
      ['mix', '>'],
    ],
  },
  {
    key: 'final-polish',
    name: 'Final Polish',
    about: 'An EQ and a gentle compressor that hold a whole mix together: put it before the Output',
    input: 2,
    output: 2,
    nodes: {
      eq: { type: 'eq', config: STEREO, params: { bass_db: 1, mid_db: -1, treble_db: 2 } },
      glue: {
        type: 'compressor',
        config: STEREO,
        params: { sustain: 0.2, attack_ms: 30, mix: 0.5, level_db: 0 },
      },
    },
    chains: [['<', 'eq', 'glue', '>']],
  },
];

const nordlicht = (part: string, level_db = 0): Part => ({
  type: 'player',
  config: { sample: `riff-nordlicht-${part}` },
  params: { level_db },
});

/** A rig: nodes of its own and whole lanes, which go by their keys. */
interface RigPlan extends BuiltIn, Patch {
  style: string;
  lanes: readonly string[];
  closed?: readonly string[];
  /** What goes below the end of the first row, in rows of its own, for the rig to fit a screen. */
  rows?: readonly (readonly string[])[];
}

/** A guitar (or, to hear it without one, a riff) through one lane after the other. */
function starter(
  about: BuiltIn & { style: string },
  sample: string,
  lanes: readonly string[],
  level_db = 0,
  closed: readonly string[] = [],
): RigPlan {
  return {
    ...about,
    lanes,
    closed,
    nodes: {
      input: { type: 'input' },
      player: { type: 'player', config: { sample } },
      output: { type: 'output', params: { level_db } },
    },
    chains: [['input', 'player', ...lanes, 'output']],
  };
}

/** One sound each, to start from: from the simplest to the largest. */
export const STARTERS: readonly RigPlan[] = [
  starter(
    {
      key: 'crystal-clean',
      name: 'Crystal Clean',
      style: 'Clean',
      about:
        'Sparkling arpeggios: a compressed clean amp with a wide chorus that drifts around you',
    },
    'riff-arpeggio',
    ['glass-clean'],
    3,
  ),
  starter(
    {
      key: 'fuzzy-blues',
      name: 'Fuzzy Blues',
      style: 'Fuzz',
      about: 'A fuzz pushes a small combo, and a slow phaser swirls behind it',
    },
    'riff-blues',
    ['swirling-fuzz'],
  ),
  starter(
    {
      key: 'heavy-riffs',
      name: 'Heavy Riffs',
      style: 'High gain',
      about: 'Two amps at once, one on each side: a tight wall of rhythm guitar',
    },
    'riff-heavy',
    ['wide-rhythm'],
  ),
  starter(
    {
      key: 'soaring-solo',
      name: 'Soaring Solo',
      style: 'Lead',
      about: 'Notes that sustain for ages, with echoes from side to side',
    },
    'riff-nordlicht-lead',
    ['singing-lead'],
  ),
  starter(
    {
      key: 'endless-room',
      name: 'Endless Room',
      style: 'Ambient',
      about: 'A shimmering clean guitar in front of a huge room: play slowly',
    },
    'riff-nordlicht-clean',
    ['glass-clean', 'open-space'],
    3,
    ['open-space'],
  ),
];

/** Two leads, a rhythm and a clean guitar, each with a lane. */
export const SHOWCASE: RigPlan = {
  key: 'showcase',
  name: 'Showcase: Nordlicht',
  style: 'Full band',
  about:
    'Four guitars at once, in stereo. Your own goes through the lane of the lead: bypass its sample player, and play the solo yourself',
  lanes: [
    'singing-lead',
    'swirling-fuzz',
    'wide-rhythm',
    'glass-clean',
    'open-space',
    'final-polish',
  ],
  closed: ['open-space', 'final-polish'],
  rows: [
    ['mixer', 'open-space'],
    ['final-polish', 'stereo'],
    ['spectrum', 'output'],
  ],
  nodes: {
    input: { type: 'input' },
    lead: nordlicht('lead'),
    second: nordlicht('second'),
    rhythm: nordlicht('rhythm'),
    clean: nordlicht('clean'),
    mixer: {
      type: 'mix',
      config: { ...STEREO, inputs: 4 },
      params: { in_db: 0, in2_db: -3, in3_db: -2.5, in4_db: 0, pan: -0.35, pan2: 0.4 },
    },
    stereo: { type: 'stereo' },
    spectrum: { type: 'spectrum' },
    output: { type: 'output' },
  },
  chains: [
    ['input', 'lead', 'singing-lead', 'mixer'],
    ['second', 'swirling-fuzz', 'mixer:in2'],
    ['rhythm', 'wide-rhythm', 'mixer:in3'],
    ['clean', 'glass-clean', 'mixer:in4'],
    ['mixer', 'open-space', 'final-polish', 'stereo', 'spectrum', 'output'],
  ],
};

function nodesOf(patch: Patch, lane: string | null, prefix = ''): GraphNode[] {
  return Object.entries(patch.nodes).map(([id, { type, params = {}, config = {} }], i) => ({
    id: prefix + id,
    type,
    lane,
    // In the order they are written down in, for the layout to keep to.
    x: 0,
    y: i,
    params,
    config,
    bypass: false,
  }));
}

function cablesOf(patch: Patch, prefix: string, end: (id: string, port: string) => End): Cable[] {
  const jack = (at: string, port: string) => {
    const [id = '', named = port] = at.split(':');
    return end(id, named);
  };
  return patch.chains.flatMap((chain, i) =>
    chain.slice(1).map((to, j) => ({
      id: `${prefix}c${String(i)}-${String(j)}`,
      from: jack(chain[j] ?? '', 'out'),
      to: jack(to, 'in'),
    })),
  );
}

interface Pieces {
  nodes: GraphNode[];
  lanes: Lane[];
  cables: Cable[];
}

/** A lane with what is in it; `y` orders it among others. */
function lanePieces(plan: LanePlan, y = 0): Pieces {
  const { key: id, name, input, output } = plan;
  // (Not a slash: that is for the hidden nodes of its footswitch.)
  const prefix = `${id}.`;
  const lane: Lane = {
    ...{ id, name, parent: null, collapsed: false, bypass: false, cutOff: false },
    ...{ x: 0, y, w: 0, h: 0 },
    jacks: [
      { id: 'in', dir: 'in', kind: 'audio', channels: input, label: 'In' },
      { id: 'out', dir: 'out', kind: 'audio', channels: output, label: 'Out' },
    ],
  };
  const cables = cablesOf(plan, prefix, (node, port) =>
    node === '<' || node === '>'
      ? { id, port: node === '<' ? 'in' : 'out', inner: true }
      : { id: prefix + node, port },
  );
  return { nodes: nodesOf(plan, id, prefix), lanes: [lane], cables };
}

/** A graph of the pieces, with the defaults filled in and everything in its place. */
function assemble(cat: Catalogue, pieces: Pieces, closed: readonly string[] = []): Graph {
  let g = graphFromDocument(pieces, cat);
  for (const lane of closed) g = setCollapsed(g, lane, true);
  const { nodes, lanes } = autoLayout(g, cat);
  return followSignals(placeItems(g, nodes, lanes), cat);
}

/** Puts `rows` below each other, from where the first of them starts. */
function placeRows(g: Graph, cat: Catalogue, rows: readonly (readonly string[])[]): Graph {
  const start = itemRect(g, cat, rows[0]?.[0] ?? '');
  if (!start) return g;
  let { y } = start;
  for (const row of rows) {
    let { x } = start;
    let height = 0;
    for (const id of row) {
      const at = itemRect(g, cat, id);
      if (!at) continue;
      const [nodes, lanes] = g.lanes[id] ? [[], [id]] : [[id], []];
      g = moveItems(g, nodes, lanes, x - at.x, y - at.y);
      x += at.w + 4 * GRID;
      height = Math.max(height, at.h);
    }
    y += height + 8 * GRID;
  }
  return g;
}

/** The lanes that come with Klirr. `cat` has the built-in nodes. */
export function builtInLanes(cat: Catalogue): BuiltInLane[] {
  return LANES.map((plan) => {
    const g = assemble(cat, lanePieces(plan));
    const { key, name, about } = plan;
    return { key, name, about, lane: snippetToRaw(copyItems(g, [], [key])) };
  });
}

/** The rigs that come with Klirr, the showcase last. */
export function builtInRigs(cat: Catalogue): BuiltInRig[] {
  return [...STARTERS, SHOWCASE].map((plan) => {
    const { key, name, style, about, lanes, closed, rows } = plan;
    const parts = lanes.flatMap((lane, i) => {
      const found = LANES.find((l) => l.key === lane);
      return found ? [lanePieces(found, i)] : [];
    });
    const pieces: Pieces = {
      nodes: [...nodesOf(plan, null), ...parts.flatMap((p) => p.nodes)],
      lanes: parts.flatMap((p) => p.lanes),
      cables: [
        ...parts.flatMap((p) => p.cables),
        ...cablesOf(plan, '', (id, port) => ({ id, port })),
      ],
    };
    const g = placeRows(assemble(cat, pieces, closed), cat, rows ?? []);
    return { key, name, style, about, rig: graphToDocument(g) };
  });
}
