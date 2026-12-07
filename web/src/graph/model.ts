// Read-only questions about a graph: what a cable end is, where it lives, what is inside what.

import type { Catalogue } from './catalogue';
import type { Cable, Channels, End, Graph, GraphNode, Lane, PortKind, PortSpec } from './types';

/** What a cable end is: where signal comes from (`source`) or goes to (`sink`). */
export interface EndInfo {
  role: 'source' | 'sink';
  kind: PortKind;
  channels: Channels;
  /** The lane the cable on this end lives in (null: top level). */
  scope: string | null;
  label: string;
}

export function sameEnd(a: End, b: End): boolean {
  return a.id === b.id && a.port === b.port && !a.inner === !b.inner;
}

/**
 * A node's jacks. A node of a type the catalogue does not know ("missing", e.g. a model
 * file that is not on this machine) keeps the jacks its cables use, so nothing is lost.
 */
export function nodePorts(g: Graph, cat: Catalogue, node: GraphNode): readonly PortSpec[] {
  const def = cat.get(node.type);
  if (def) return def.ports(node.config);
  const ports: PortSpec[] = [];
  for (const c of Object.values(g.cables)) {
    for (const [end, dir] of [
      [c.from, 'out'],
      [c.to, 'in'],
    ] as const) {
      if (end.id === node.id && !ports.some((p) => p.id === end.port)) {
        ports.push({ id: end.port, dir, kind: 'audio', channels: 1, label: end.port });
      }
    }
  }
  return ports;
}

export function isMissing(cat: Catalogue, node: GraphNode): boolean {
  return cat.get(node.type) === undefined;
}

/** What `end` is, or null if it names no jack of this graph. */
export function endInfo(g: Graph, cat: Catalogue, end: End): EndInfo | null {
  const node = g.nodes[end.id];
  if (node) {
    if (end.inner) return null;
    const port = nodePorts(g, cat, node).find((p) => p.id === end.port);
    if (!port) return null;
    return {
      role: port.dir === 'out' ? 'source' : 'sink',
      kind: port.kind,
      channels: port.channels,
      scope: node.lane,
      label: port.label,
    };
  }
  const lane = g.lanes[end.id];
  const jack = lane?.jacks.find((j) => j.id === end.port);
  if (!lane || !jack) return null;
  // Outside, an `in` jack takes signal (a sink); inside, it gives it on (a source).
  const takes = (jack.dir === 'in') !== Boolean(end.inner);
  return {
    role: takes ? 'sink' : 'source',
    kind: jack.kind,
    channels: jack.channels,
    scope: end.inner ? lane.id : lane.parent,
    label: jack.label,
  };
}

/** The cable plugged into `end`, if any (one cable per jack). */
export function cableAt(g: Graph, end: End): Cable | undefined {
  return Object.values(g.cables).find((c) => sameEnd(c.from, end) || sameEnd(c.to, end));
}

/** Cables touching a node or either face of a lane. */
export function cablesOf(g: Graph, id: string): Cable[] {
  return Object.values(g.cables).filter((c) => c.from.id === id || c.to.id === id);
}

/** The jack a signal comes from: walks back from `end` through lane jacks, to a node if it can. */
export function sourceOf(g: Graph, end: End, cables: readonly Cable[]): End {
  let src = end;
  for (let step = 0; g.lanes[src.id] && step <= cables.length; step++) {
    const other: End = src.inner ? { id: src.id, port: src.port } : { ...src, inner: true };
    const feeding = cables.find((x) => sameEnd(x.to, other));
    if (!feeding) break;
    src = feeding.from;
  }
  return src;
}

/** Whether a cable carries a mono or a stereo signal: what the node gives that it comes from. */
export function signalChannels(g: Graph, cat: Catalogue, cable: Cable): Channels {
  return channelsFrom(g, cat, cable.from);
}

/** Whether the jack `end` gives a mono or a stereo signal; through a lane, what comes into it. */
export function channelsFrom(g: Graph, cat: Catalogue, end: End): Channels {
  const source = sourceOf(g, end, Object.values(g.cables));
  return g.nodes[source.id] ? (endInfo(g, cat, source)?.channels ?? 1) : 1;
}

/** 1 for a top-level lane, 2 for a lane inside it, and so on. */
export function laneDepth(g: Graph, laneId: string | null): number {
  let depth = 0;
  const seen = new Set<string>();
  for (let id = laneId; id !== null && !seen.has(id); id = g.lanes[id]?.parent ?? null) {
    seen.add(id);
    depth++;
  }
  return depth;
}

/** How many lane levels sit below `laneId` (0 for a lane with no lanes inside). */
export function laneHeight(g: Graph, laneId: string): number {
  let h = 0;
  for (const l of Object.values(g.lanes)) {
    if (l.parent === laneId) h = Math.max(h, 1 + laneHeight(g, l.id));
  }
  return h;
}

/** Whether `laneId` is `ancestor` or lies inside it, at any depth. */
export function laneWithin(g: Graph, laneId: string | null, ancestor: string): boolean {
  const seen = new Set<string>();
  for (let id = laneId; id !== null && !seen.has(id); id = g.lanes[id]?.parent ?? null) {
    if (id === ancestor) return true;
    seen.add(id);
  }
  return false;
}

/** The lanes whose edges lie between two scopes, in the order a signal from → to crosses them. */
export function edgesBetween(
  g: Graph,
  from: string | null,
  to: string | null,
): { leaves: string[]; enters: string[] } {
  const around = (scope: string | null) => {
    const lanes: string[] = [];
    for (let id = scope; id !== null && !lanes.includes(id); id = g.lanes[id]?.parent ?? null) {
      lanes.push(id);
    }
    return lanes;
  };
  const a = around(from);
  const b = around(to);
  return {
    leaves: a.filter((l) => !b.includes(l)),
    enters: b.filter((l) => !a.includes(l)).reverse(),
  };
}

/** The scope a cable end lies in (as in `EndInfo`), whether or not its jack exists. */
export function scopeOfEnd(g: Graph, end: End): string | null {
  return end.inner ? end.id : scopeOf(g, end.id);
}

/** A lane jack's other face. */
export function otherFace({ id, port, inner }: End): End {
  return inner ? { id, port } : { id, port, inner: true };
}

/** The scope an item sits in: a node's lane or a lane's parent. */
export function scopeOf(g: Graph, id: string): string | null {
  return g.nodes[id]?.lane ?? g.lanes[id]?.parent ?? null;
}

/** Everything inside a lane, at any depth (not the lane itself). */
export function laneContents(g: Graph, laneId: string): { nodes: string[]; lanes: string[] } {
  const lanes = Object.values(g.lanes)
    .filter((l) => l.id !== laneId && laneWithin(g, l.id, laneId))
    .map((l) => l.id);
  const nodes = Object.values(g.nodes)
    .filter((n) => laneWithin(g, n.lane, laneId))
    .map((n) => n.id);
  return { nodes, lanes };
}

/** Items in a scope: nodes and lanes whose lane/parent is `scope`. */
export function itemsIn(g: Graph, scope: string | null): { nodes: GraphNode[]; lanes: Lane[] } {
  return {
    nodes: Object.values(g.nodes).filter((n) => n.lane === scope),
    lanes: Object.values(g.lanes).filter((l) => l.parent === scope),
  };
}

/**
 * The point a signal passes through at a cable end: a node's jack, or a lane jack (whose two
 * faces are one pass-through).
 */
export function endVertex(end: End): string {
  return `${end.id}#${end.port}`;
}

/**
 * Which of a node's inputs feed which outputs. By default every input feeds every output; a
 * type with an effects loop says so (`in` → `send`, `return` → `out`), so that a pedal
 * between its send and return is not taken for a loop.
 */
export function nodeRoutes(g: Graph, cat: Catalogue, node: GraphNode): [string, string][] {
  const ports = nodePorts(g, cat, node);
  const ids = new Set(ports.map((p) => p.id));
  const routes = cat.get(node.type)?.routes;
  if (routes) return routes.filter(([i, o]) => ids.has(i) && ids.has(o)).map(([i, o]) => [i, o]);
  const ins = ports.filter((p) => p.dir === 'in');
  const outs = ports.filter((p) => p.dir === 'out');
  return ins.flatMap((i) => outs.map((o): [string, string] => [i.id, o.id]));
}

/** Signal flow as an adjacency list over jacks (see `endVertex`). */
export function signalAdjacency(g: Graph, cat: Catalogue): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    const list = adj.get(a);
    if (list) list.push(b);
    else adj.set(a, [b]);
  };
  for (const c of Object.values(g.cables)) add(endVertex(c.from), endVertex(c.to));
  for (const n of Object.values(g.nodes)) {
    for (const [i, o] of nodeRoutes(g, cat, n)) add(`${n.id}#${i}`, `${n.id}#${o}`);
  }
  return adj;
}

/** Whether signal can flow from `from` to `to` (vertices of `signalAdjacency`). */
export function reaches(adj: ReadonlyMap<string, readonly string[]>, from: string, to: string) {
  if (from === to) return true;
  const seen = new Set([from]);
  const stack = [from];
  for (let v = stack.pop(); v !== undefined; v = stack.pop()) {
    for (const w of adj.get(v) ?? []) {
      if (w === to) return true;
      if (!seen.has(w)) {
        seen.add(w);
        stack.push(w);
      }
    }
  }
  return false;
}

/** Whether a cable from `from` to `to` would close a loop. */
export function wouldLoop(g: Graph, cat: Catalogue, from: End, to: End): boolean {
  return reaches(signalAdjacency(g, cat), endVertex(to), endVertex(from));
}
