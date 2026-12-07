// The rig graph: nodes with jacks, cables between jacks, and lanes that hold chains.
//
// This is the editor's model. It knows nothing about audio, the DOM or concrete node types
// (those come from a `Catalogue`). Graphs are immutable: every operation returns a new one.

/** Signal direction of a jack, seen from its node: `in` takes signal, `out` gives it. */
export type Dir = 'in' | 'out';

/**
 * What a jack carries; jacks of different kinds never connect. `control` carries slow
 * values rather than sound (an expression pedal's position); no node type uses it yet.
 */
export type PortKind = 'audio' | 'control';

/** Mono or stereo. Cables between the two are allowed; the engine up- or down-mixes. */
export type Channels = 1 | 2;

/** A jack of a node type. */
export interface PortSpec {
  /**
   * Stable within a category (`in`, `out`, `in2`, `out_a`, …): when a node switches to
   * another model, a cable stays on a jack only if the new model has a jack of the same id.
   */
  id: string;
  dir: Dir;
  kind: PortKind;
  channels: Channels;
  label: string;
}

/** Settings of a node that are not knobs (mono/stereo, number of inputs, model file). */
export type ConfigValue = string | number | boolean;
export type Config = Readonly<Record<string, ConfigValue>>;

export interface GraphNode {
  readonly id: string;
  /** Key of the node type in the catalogue. Unknown types are kept as "missing" nodes. */
  readonly type: string;
  /** The lane the node sits in; null for the top level. */
  readonly lane: string | null;
  /** Top-left corner in world coordinates. */
  readonly x: number;
  readonly y: number;
  readonly params: Readonly<Record<string, number>>;
  readonly config: Config;
  /** Footswitch: a bypassed node passes its input straight through. */
  readonly bypass: boolean;
}

/**
 * A jack on a lane's edge. Seen from outside, an `in` jack takes signal into the lane; inside,
 * the same jack gives that signal to the lane's contents (and the other way round for `out`).
 */
export interface LaneJack {
  readonly id: string;
  readonly dir: Dir;
  readonly kind: PortKind;
  readonly channels: Channels;
  readonly label: string;
  /**
   * Made for a cable that crosses the lane's edge, rather than by the user: it goes once nothing
   * is plugged into it any more (see `dropSpareJacks`).
   */
  readonly auto?: true;
}

/** A named container for a chain: nodes and further lanes, with its own jacks. */
export interface Lane {
  readonly id: string;
  readonly name: string;
  /** The lane this one sits in; null for the top level. */
  readonly parent: string | null;
  readonly collapsed: boolean;
  /** Footswitch: the signal goes past a bypassed lane, if it has one (see `hasFootswitch`). */
  readonly bypass: boolean;
  /** Bypassing it cuts off echoes in it, rather than letting them ring out. */
  readonly cutOff: boolean;
  /** Bounds when open, in world coordinates. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly jacks: readonly LaneJack[];
}

/**
 * One end of a cable: a node's jack, or a lane's jack. A lane jack has two faces: the
 * outer one (`inner` absent) for cables outside the lane, the inner one for cables inside.
 * Node and lane ids share one namespace, so `id` alone says which it is.
 */
export interface End {
  readonly id: string;
  readonly port: string;
  readonly inner?: true;
}

/** A cable from a signal source (`from`) to a signal sink (`to`). */
export interface Cable {
  readonly id: string;
  readonly from: End;
  readonly to: End;
}

export interface Graph {
  readonly nodes: Readonly<Record<string, GraphNode>>;
  readonly lanes: Readonly<Record<string, Lane>>;
  readonly cables: Readonly<Record<string, Cable>>;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

/** Most nodes in one graph. The engine takes more, for the ones it needs to switch lanes. */
export const MAX_NODES = 64;

/** Deepest nesting of lanes (a top-level lane has depth 1). */
export const MAX_LANE_DEPTH = 4;

export function emptyGraph(): Graph {
  return { nodes: {}, lanes: {}, cables: {} };
}

/** Makes ids for new nodes (`n`), lanes (`l`) and cables (`c`). */
export type IdGen = (prefix: 'n' | 'l' | 'c') => string;

/** Random ids, unique enough to paste between graphs without clashes. */
export const randomId: IdGen = (prefix) => {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
};

/** Ids `n1`, `c2`, `l3`, … from one counter; for tests and reproducible output. */
export function counterIds(start = 1): IdGen {
  let next = start;
  return (prefix) => `${prefix}${next++}`;
}
