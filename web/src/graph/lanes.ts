// Lanes: named containers for chains, with their own jacks. They nest, close and open, and
// can be grouped from a selection or dissolved again without losing a connection.

import type { Catalogue } from './catalogue';
import { endInfo, laneDepth, laneHeight, laneWithin, sameEnd, scopeOf } from './model';
import {
  filterRecord,
  mapRecord,
  omit,
  refuse,
  strip,
  withLane,
  type Reconciled,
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

function jackLabel(lane: Lane, dir: Dir): string {
  const n = lane.jacks.filter((j) => j.dir === dir).length + 1;
  const base = dir === 'in' ? 'In' : 'Out';
  return n === 1 ? base : `${base} ${n}`;
}

export function addLaneJack(
  g: Graph,
  laneId: string,
  dir: Dir,
  channels: Channels = 1,
  label?: string,
): Result<{ jack: string }> {
  const lane = g.lanes[laneId];
  if (!lane) return refuse('unknown');
  const jack: LaneJack = {
    id: freeJackId(lane, dir),
    dir,
    kind: 'audio',
    channels,
    label: label ?? jackLabel(lane, dir),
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

export function renameLaneJack(g: Graph, laneId: string, jackId: string, label: string): Graph {
  const lane = g.lanes[laneId];
  const clean = label.replace(/\s+/g, ' ').trim().slice(0, MAX_JACK_LABEL);
  if (!lane || !clean) return g;
  return withLane(g, {
    ...lane,
    jacks: lane.jacks.map((j) => (j.id === jackId ? { ...j, label: clean } : j)),
  });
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
 * Moves nodes and lanes into another lane (or the top level). Positions do not change.
 * Their cables to items left behind would cross a lane's edge, so they come out: plug them
 * in again through the lane's jacks. (`groupIntoLane` keeps such connections instead.)
 */
export function moveIntoLane(
  g: Graph,
  cat: Catalogue,
  nodeIds: readonly string[],
  laneIds: readonly string[],
  target: string | null,
): Result<Reconciled> {
  if (target !== null && !g.lanes[target]) return refuse('unknown');
  if (!canNest(g, laneIds, target)) return refuse('limit');
  const nodes = new Set(nodeIds.filter((n) => g.nodes[n]));
  const lanes = new Set(laneIds.filter((l) => g.lanes[l]));
  let next: Graph = {
    ...g,
    nodes: mapRecord(g.nodes, (n) => (nodes.has(n.id) ? { ...n, lane: target } : n)),
    lanes: mapRecord(g.lanes, (l) => (lanes.has(l.id) ? { ...l, parent: target } : l)),
  };
  const detached = Object.values(next.cables).filter((c) => {
    const a = endInfo(next, cat, c.from);
    const b = endInfo(next, cat, c.to);
    return !a || !b || a.scope !== b.scope;
  });
  if (detached.length > 0) {
    const ids = new Set(detached.map((c) => c.id));
    next = { ...next, cables: filterRecord(next.cables, (c) => !ids.has(c.id)) };
  }
  return { ok: true, graph: next, detached };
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
      const other: End = at.inner ? { id: laneId, port: at.port } : { ...at, inner: true };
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
