// Lanes: named containers for chains, with their own jacks. They nest, close and open, and
// can be grouped from a selection or dissolved again without losing a connection.

import type { Catalogue } from './catalogue';
import {
  edgesBetween,
  endInfo,
  endVertex,
  laneDepth,
  laneHeight,
  laneWithin,
  otherFace,
  sameEnd,
  scopeOf,
  scopeOfEnd,
} from './model';
import {
  checkCable,
  disconnect,
  filterRecord,
  mapRecord,
  omit,
  refuse,
  strip,
  withLane,
  type ConnectOptions,
  type Result,
} from './ops';
import {
  MAX_LANE_DEPTH,
  type Cable,
  type Channels,
  type Dir,
  type End,
  type Graph,
  type IdGen,
  type Lane,
  type LaneJack,
  type Rect,
} from './types';

/** Longest lane name, in characters. */
export const MAX_LANE_NAME = 40;

/** Longest label of a lane's jack, in characters. */
export const MAX_JACK_LABEL = 24;

export function cleanLaneName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_LANE_NAME).trim();
}

export interface NewLane {
  name: string;
  parent?: string | null;
  rect: Rect;
}

export function createLane(g: Graph, newId: IdGen, spec: NewLane): Result<{ lane: string }> {
  const parent = spec.parent ?? null;
  if (parent !== null && !g.lanes[parent]) return refuse('unknown');
  if (laneDepth(g, parent) + 1 > MAX_LANE_DEPTH) return refuse('limit');
  const lane: Lane = {
    id: newId('l'),
    name: cleanLaneName(spec.name) || 'Lane',
    parent,
    collapsed: false,
    bypass: false,
    cutOff: false,
    ...spec.rect,
    jacks: [],
  };
  return { ok: true, graph: withLane(g, lane), lane: lane.id };
}

export function renameLane(g: Graph, laneId: string, name: string): Graph {
  const lane = g.lanes[laneId];
  const clean = cleanLaneName(name);
  if (!lane || !clean || clean === lane.name) return g;
  return withLane(g, { ...lane, name: clean });
}

export function setCollapsed(g: Graph, laneId: string, collapsed: boolean): Graph {
  const lane = g.lanes[laneId];
  if (!lane || lane.collapsed === collapsed) return g;
  return withLane(g, { ...lane, collapsed });
}

export function setCutOff(g: Graph, laneId: string, cutOff: boolean): Graph {
  const lane = g.lanes[laneId];
  if (!lane || lane.cutOff === cutOff) return g;
  return withLane(g, { ...lane, cutOff });
}

export function setLaneRect(g: Graph, laneId: string, rect: Rect): Graph {
  const lane = g.lanes[laneId];
  if (!lane) return g;
  return withLane(g, { ...lane, ...rect });
}

/** A jack id not yet used on the lane: `in`, `in2`, `in3`, … (or `out`, …). */
function freeJackId(lane: Lane, dir: Dir): string {
  const used = new Set(lane.jacks.map((j) => j.id));
  for (let i = 1; ; i++) {
    const id = i === 1 ? dir : `${dir}${i}`;
    if (!used.has(id)) return id;
  }
}

/** A label no jack of the lane has yet: `In`, `In 2`, … (or `Out`, …). */
function freeJackLabel(lane: Lane, dir: Dir): string {
  const used = new Set(lane.jacks.map((j) => j.label));
  const base = dir === 'in' ? 'In' : 'Out';
  for (let i = 1; ; i++) {
    const label = i === 1 ? base : `${base} ${i}`;
    if (!used.has(label)) return label;
  }
}

export function addLaneJack(
  g: Graph,
  laneId: string,
  dir: Dir,
  channels: Channels = 1,
  auto = false,
): Result<{ jack: string }> {
  const lane = g.lanes[laneId];
  if (!lane) return refuse('unknown');
  const jack: LaneJack = {
    id: freeJackId(lane, dir),
    dir,
    kind: 'audio',
    channels,
    label: freeJackLabel(lane, dir),
    ...(auto && { auto: true }),
  };
  return { ok: true, graph: withLane(g, { ...lane, jacks: [...lane.jacks, jack] }), jack: jack.id };
}

/** Removes a lane jack and the cables on both its faces. */
export function removeLaneJack(g: Graph, laneId: string, jackId: string): Graph {
  const lane = g.lanes[laneId];
  if (!lane?.jacks.some((j) => j.id === jackId)) return g;
  const on = (e: End) => e.id === laneId && e.port === jackId;
  return {
    ...withLane(g, { ...lane, jacks: lane.jacks.filter((j) => j.id !== jackId) }),
    cables: filterRecord(g.cables, (c) => !on(c.from) && !on(c.to)),
  };
}

/** The jacks of a lane that nothing is plugged into, on neither face. */
export function spareJacks(g: Graph, laneId: string): LaneJack[] {
  const plugged = new Set<string>();
  for (const { from, to } of Object.values(g.cables)) {
    for (const end of [from, to]) if (end.id === laneId) plugged.add(end.port);
  }
  return g.lanes[laneId]?.jacks.filter((j) => !plugged.has(j.id)) ?? [];
}

/** Removes the jacks of a lane that nothing is plugged into. */
export function removeSpareJacks(g: Graph, laneId: string): Graph {
  return spareJacks(g, laneId).reduce((next, j) => removeLaneJack(next, laneId, j.id), g);
}

/** Removes every lane's jacks that were made for a cable and that no cable uses any more. */
export function dropSpareJacks(g: Graph): Graph {
  let next = g;
  for (const l of Object.values(g.lanes)) {
    if (!l.jacks.some((j) => j.auto)) continue;
    for (const j of spareJacks(g, l.id)) if (j.auto) next = removeLaneJack(next, l.id, j.id);
  }
  return next;
}

/** Names a jack. One that was made for a cable is the user's from now on. */
export function renameLaneJack(g: Graph, laneId: string, jackId: string, label: string): Graph {
  const lane = g.lanes[laneId];
  const clean = label.replace(/\s+/g, ' ').trim().slice(0, MAX_JACK_LABEL);
  if (!lane || !clean) return g;
  return withLane(g, {
    ...lane,
    jacks: lane.jacks.map(({ auto, ...j }) =>
      j.id === jackId ? { ...j, label: clean } : auto ? { ...j, auto } : j,
    ),
  });
}

// ── Cables across edges ────────────────────────────────────────────────────────

/** Where a signal crosses a lane's edge, and through which jack: null for a new one. */
export interface Crossing {
  lane: string;
  dir: Dir;
  jack: string | null;
}

/**
 * The way of a signal from one scope into another: out of the lanes around the one, into those
 * around the other, through spare jacks if there are any. `first` are the jacks (see
 * `endVertex`) to take before others.
 */
export function crossings(
  g: Graph,
  from: string | null,
  to: string | null,
  first: ReadonlySet<string> = new Set(),
): Crossing[] {
  const at = (dir: Dir) => (lane: string) => {
    const spare = spareJacks(g, lane).filter((j) => j.dir === dir);
    const jack = spare.find((j) => first.has(endVertex({ id: lane, port: j.id }))) ?? spare[0];
    return { lane, dir, jack: jack?.id ?? null };
  };
  const { leaves, enters } = edgesBetween(g, from, to);
  return [...leaves.map(at('out')), ...enters.map(at('in'))];
}

/** Runs a cable between two jacks in any lanes, through jacks at the edges it crosses. */
function plugThrough(
  g: Graph,
  newId: IdGen,
  from: End,
  to: End,
  channels: Channels,
  first?: ReadonlySet<string>,
): Graph {
  let next = g;
  let at = from;
  const plug = (a: End, b: End) => {
    const cable: Cable = { id: newId('c'), from: strip(a), to: strip(b) };
    next = { ...next, cables: { ...next.cables, [cable.id]: cable } };
  };
  for (const c of crossings(g, scopeOfEnd(g, from), scopeOfEnd(g, to), first)) {
    let port = c.jack;
    if (port === null) {
      const added = addLaneJack(next, c.lane, c.dir, channels, true);
      if (!added.ok) return g;
      next = added.graph;
      port = added.jack;
    }
    const outer: End = { id: c.lane, port };
    const inner = otherFace(outer);
    plug(at, c.dir === 'in' ? outer : inner);
    at = c.dir === 'in' ? inner : outer;
  }
  plug(at, to);
  return next;
}

/** Like `connect`, but the jacks may be in different lanes (see `ConnectOptions.across`). */
export function connectAcross(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  a: End,
  b: End,
  opts: ConnectOptions = {},
): Result {
  const check = checkCable(g, cat, a, b, { ...opts, across: true });
  if (!check.ok) return check;
  const { from, to, replaces } = check;
  const channels = endInfo(g, cat, from)?.channels ?? 1;
  const base = disconnect(g, ...replaces.map((c) => c.id));
  return { ok: true, graph: plugThrough(base, newId, from, to, channels) };
}

/**
 * Whether lanes `laneIds` may move into `target` (null: the top level): not into
 * themselves, and not deeper than `MAX_LANE_DEPTH`.
 */
function canNest(g: Graph, laneIds: readonly string[], target: string | null): boolean {
  const base = laneDepth(g, target);
  return laneIds.every(
    (l) =>
      (target === null || !laneWithin(g, target, l)) &&
      base + 1 + laneHeight(g, l) <= MAX_LANE_DEPTH,
  );
}

/**
 * Moves nodes and lanes into another lane (or the top level). Positions do not change, and nor
 * does where the signal goes: each connection of what moves takes the shortest way to where it
 * is now, so it no longer runs through the jacks of lanes it need not enter or leave, and runs
 * through new ones where it must. (The old ones stay, spare; see `dropSpareJacks`.)
 */
export function moveIntoLane(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  nodeIds: readonly string[],
  laneIds: readonly string[],
  target: string | null,
): Result {
  if (target !== null && !g.lanes[target]) return refuse('unknown');
  if (!canNest(g, laneIds, target)) return refuse('limit');
  const nodes = new Set(nodeIds.filter((n) => g.nodes[n]));
  const lanes = new Set(laneIds.filter((l) => g.lanes[l]));
  const moved = new Set([...nodes, ...lanes]);
  const placed: Graph = {
    ...g,
    nodes: mapRecord(g.nodes, (n) => (nodes.has(n.id) ? { ...n, lane: target } : n)),
    lanes: mapRecord(g.lanes, (l) => (lanes.has(l.id) ? { ...l, parent: target } : l)),
  };
  const runs = runsOf(g, moved, target).filter(({ cables, from, to }) => {
    const inPlace = from && to && scopeOfEnd(placed, from) === scopeOfEnd(placed, to);
    return cables.length > 1 || !inPlace;
  });
  let next = disconnect(placed, ...runs.flatMap((r) => r.cables.map((c) => c.id)));
  const freed = new Set(
    runs.flatMap((r) => r.cables.flatMap((c) => [endVertex(c.from), endVertex(c.to)])),
  );
  for (const { from, to } of runs) {
    if (!from || !to) continue;
    const channels = endInfo(g, cat, from)?.channels ?? 1;
    next = plugThrough(next, newId, from, to, channels, freed);
  }
  return { ok: true, graph: next };
}

/** A connection through the jacks of lanes. An end is null if a jack on that side leads nowhere. */
interface Run {
  cables: Cable[];
  from: End | null;
  to: End | null;
}

/**
 * The connections of items that are to move into `target`, followed through the jacks of the
 * lanes they leave or enter that way. (Through other lanes they run as the user laid them.)
 */
function runsOf(g: Graph, moved: ReadonlySet<string>, target: string | null): Run[] {
  const edges = [...moved].map((id) => edgesBetween(g, scopeOf(g, id), target));
  const crossed = new Set(edges.flatMap((e) => [...e.leaves, ...e.enters]));
  const isMoved = (e: End) => !e.inner && moved.has(e.id);
  const isPassed = (e: End) => crossed.has(e.id) && !isMoved(e);
  const list = Object.values(g.cables);
  const seen = new Set<Cable>();
  const runs: Run[] = [];
  for (const c of list) {
    if (seen.has(c) || !(isMoved(c.from) || isMoved(c.to))) continue;
    const run: Run = { cables: [c], from: c.from, to: c.to };
    while (run.from && isPassed(run.from)) {
      const face = otherFace(run.from);
      const before = list.find((x) => sameEnd(x.to, face));
      if (before) run.cables.unshift(before);
      run.from = before?.from ?? null;
    }
    while (run.to && isPassed(run.to)) {
      const face = otherFace(run.to);
      const after = list.find((x) => sameEnd(x.from, face));
      if (after) run.cables.push(after);
      run.to = after?.to ?? null;
    }
    for (const x of run.cables) seen.add(x);
    runs.push(run);
  }
  return runs;
}

/**
 * Packs nodes and lanes that sit side by side (in one scope) into a new lane around them.
 * Every cable between a packed item and one left outside is routed through a new jack on
 * the lane's edge, so the signal keeps flowing exactly as before.
 */
export function groupIntoLane(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  nodeIds: readonly string[],
  laneIds: readonly string[],
  name: string,
  rect: Rect,
): Result<{ lane: string }> {
  const items = new Set([...nodeIds, ...laneIds]);
  if (items.size === 0) return refuse('unknown');
  const scopes = new Set([...items].map((id) => scopeOf(g, id)));
  const missing = [...items].some((id) => !g.nodes[id] && !g.lanes[id]);
  if (missing || scopes.size !== 1) return refuse('unknown');
  const scope = [...scopes][0] ?? null;
  if (
    laneDepth(g, scope) + 1 + Math.max(0, ...laneIds.map((l) => 1 + laneHeight(g, l))) >
    MAX_LANE_DEPTH
  ) {
    return refuse('limit');
  }

  const created = createLane(g, newId, { name, parent: scope, rect });
  if (!created.ok) return created;
  const laneId = created.lane;
  let next = created.graph;
  next = {
    ...next,
    nodes: mapRecord(next.nodes, (n) => (items.has(n.id) ? { ...n, lane: laneId } : n)),
    lanes: mapRecord(next.lanes, (l) => (items.has(l.id) ? { ...l, parent: laneId } : l)),
  };

  // Cables in `scope` with exactly one end on a packed item cross the new lane's edge.
  const outerFace = (e: End) => !e.inner && items.has(e.id);
  const cables = new Map(Object.entries(next.cables));
  for (const c of Object.values(g.cables)) {
    if (endInfo(g, cat, c.from)?.scope !== scope) continue;
    const fromIn = outerFace(c.from);
    const toIn = outerFace(c.to);
    if (fromIn === toIn) continue;
    const inside = fromIn ? c.from : c.to;
    const info = endInfo(g, cat, inside);
    const dir: Dir = toIn ? 'in' : 'out';
    const added = addLaneJack(next, laneId, dir, info?.channels ?? 1);
    if (!added.ok) return added;
    next = added.graph;
    const outer: End = { id: laneId, port: added.jack };
    const inner: End = { id: laneId, port: added.jack, inner: true };
    cables.delete(c.id);
    const a: Cable =
      dir === 'in' ? { id: c.id, from: c.from, to: outer } : { id: c.id, from: outer, to: c.to };
    const b: Cable =
      dir === 'in'
        ? { id: newId('c'), from: inner, to: strip(inside) }
        : { id: newId('c'), from: strip(inside), to: inner };
    cables.set(a.id, a);
    cables.set(b.id, b);
  }
  return { ok: true, graph: { ...next, cables: Object.fromEntries(cables) }, lane: laneId };
}

/**
 * Dissolves a lane: its contents move to the lane's parent and every connection that ran
 * through one of its jacks (a cable outside and one inside) becomes a single cable.
 */
export function ungroupLane(g: Graph, newId: IdGen, laneId: string): Graph {
  const lane = g.lanes[laneId];
  if (!lane) return g;
  const onLane = (e: End) => e.id === laneId;
  const list = Object.values(g.cables);
  const cables: Record<string, Cable> = {};
  for (const c of list) if (!onLane(c.from) && !onLane(c.to)) cables[c.id] = c;
  // Follow each signal that enters one of the lane's jacks through to where it ends up
  // (possibly through several jacks, when cables inside run from jack to jack).
  for (const c of list) {
    if (onLane(c.from) || !onLane(c.to)) continue;
    let at: End = c.to;
    for (let step = 0; onLane(at) && step <= 2 * lane.jacks.length; step++) {
      const other = otherFace(at);
      const next = list.find((x) => sameEnd(x.from, other));
      if (!next) break;
      at = next.to;
    }
    if (!onLane(at)) {
      const id = newId('c');
      cables[id] = { id, from: c.from, to: at };
    }
  }
  return {
    nodes: mapRecord(g.nodes, (n) => (n.lane === laneId ? { ...n, lane: lane.parent } : n)),
    lanes: mapRecord(omit(g.lanes, new Set([laneId])), (l) =>
      l.parent === laneId ? { ...l, parent: lane.parent } : l,
    ),
    cables,
  };
}
