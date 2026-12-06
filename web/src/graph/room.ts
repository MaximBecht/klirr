// Room for lanes: an open lane is big enough for what is in it, and what stands around it
// makes way when it grows or opens, and closes up again when it closes.

import type { Catalogue } from './catalogue';
import {
  GRID,
  intersects,
  itemRect,
  LANE_LEAD,
  LANE_PAD,
  LANE_SIDE,
  laneJacksHeight,
  laneRect,
  MIN_LANE,
  unionRect,
} from './geometry';
import { groupIntoLane, setCollapsed, setLaneRect } from './lanes';
import { itemsIn, laneDepth, scopeOf } from './model';
import { moveItems, refuse, type Result } from './ops';
import type { Graph, IdGen, Lane, Point, Rect } from './types';

interface Placed {
  id: string;
  rect: Rect;
}

function placedIn(g: Graph, cat: Catalogue, scope: string | null): Placed[] {
  const { nodes, lanes } = itemsIn(g, scope);
  return [...nodes, ...lanes].flatMap(({ id }) => {
    const rect = itemRect(g, cat, id);
    return rect ? [{ id, rect }] : [];
  });
}

/** Bounds around items side by side; null if there are none. */
export function boundsOf(g: Graph, cat: Catalogue, ids: Iterable<string>): Rect | null {
  return unionRect([...ids].flatMap((id) => itemRect(g, cat, id) ?? []));
}

/** The bounds of a lane around contents with these bounds, on the grid. */
export function laneAround(contents: Rect): Rect {
  const down = (v: number) => Math.floor(v / GRID) * GRID;
  const up = (v: number) => Math.ceil(v / GRID) * GRID;
  const x = down(contents.x - LANE_SIDE);
  const y = down(contents.y - LANE_LEAD);
  return {
    x,
    y,
    w: up(contents.x + contents.w + LANE_SIDE) - x,
    h: up(contents.y + contents.h + LANE_PAD) - y,
  };
}

/** Packs items into a new lane (see `groupIntoLane`) with room for it. */
export function groupWithRoom(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  nodeIds: readonly string[],
  laneIds: readonly string[],
  name: string,
): Result<{ lane: string }> {
  const contents = boundsOf(g, cat, [...nodeIds, ...laneIds]);
  if (!contents) return refuse('unknown');
  const rect = laneAround(contents);
  const r = groupIntoLane(g, cat, newId, nodeIds, laneIds, name, rect);
  if (!r.ok) return r;
  const graph = settleLanes(makeRoom(r.graph, cat, r.lane, contents, rect), cat);
  return { ...r, graph };
}

/** `rect` for an open lane, made bigger where its contents or its jacks need it. */
export function laneRectFor(g: Graph, cat: Catalogue, lane: Lane, rect: Rect): Rect {
  const contents = unionRect(placedIn(g, cat, lane.id).map((p) => p.rect));
  const r = (contents && unionRect([rect, laneAround(contents)])) ?? rect;
  return {
    ...r,
    w: Math.max(r.w, MIN_LANE.w),
    h: Math.max(r.h, MIN_LANE.h, LANE_LEAD + laneJacksHeight(lane)),
  };
}

/**
 * Lets every open lane grow until it holds its contents, from the inside out. What a lane
 * would grow over moves out of its way.
 */
export function settleLanes(g: Graph, cat: Catalogue): Graph {
  const open = Object.values(g.lanes)
    .filter((l) => !l.collapsed)
    .map((l) => ({ id: l.id, depth: laneDepth(g, l.id) }))
    .sort((a, b) => b.depth - a.depth);
  let next = g;
  for (const { id } of open) {
    const lane = next.lanes[id];
    if (!lane) continue;
    const before = laneRect(lane);
    const after = laneRectFor(next, cat, lane, before);
    if (sameRect(before, after)) continue;
    next = makeRoom(setLaneRect(next, id, after), cat, id, before, after);
  }
  return next;
}

/**
 * Moves what stands around a lane out of its way, when its bounds grow from `before` to
 * `after`. Nothing moves if the lane has the room it needs.
 */
export function makeRoom(
  g: Graph,
  cat: Catalogue,
  laneId: string,
  before: Rect,
  after: Rect,
): Graph {
  const wide = {
    x: after.x - GRID,
    y: after.y - GRID,
    w: after.w + 2 * GRID,
    h: after.h + 2 * GRID,
  };
  const inTheWay = placedIn(g, cat, scopeOf(g, laneId)).some(
    (p) => p.id !== laneId && intersects(p.rect, wide),
  );
  return inTheWay ? shiftAround(g, cat, laneId, before, after) : g;
}

/**
 * Moves what stands around a lane along with the edges that face it. What shares a row with
 * the lane moves sideways; the rows above and below it keep their distance from that row.
 */
function shiftAround(g: Graph, cat: Catalogue, laneId: string, from: Rect, to: Rect): Graph {
  const others = placedIn(g, cat, scopeOf(g, laneId)).filter((p) => p.id !== laneId);
  let row: Placed[] = [];
  let before = span([from]);
  for (;;) {
    const { top, bottom } = before;
    const wider = others.filter(({ rect }) => rect.y < bottom && rect.y + rect.h > top);
    if (wider.length === row.length) break;
    row = wider;
    before = span([from, ...row.map((p) => p.rect)]);
  }
  const moves = new Map<string, Point>();
  for (const { id, rect } of row) {
    const by = { x: 0, y: 0 };
    if (rect.x >= from.x + from.w) by.x = to.x + to.w - (from.x + from.w);
    else if (rect.x + rect.w <= from.x) by.x = to.x - from.x;
    else if (rect.y >= from.y + from.h) by.y = to.y + to.h - (from.y + from.h);
    else if (rect.y + rect.h <= from.y) by.y = to.y - from.y;
    moves.set(id, by);
  }
  const after = span([
    to,
    ...row.map(({ id, rect }) => ({ ...rect, y: rect.y + (moves.get(id)?.y ?? 0) })),
  ]);
  let next = g;
  for (const { id, rect } of others) {
    const by = moves.get(id) ?? {
      x: 0,
      y: rect.y >= before.bottom ? after.bottom - before.bottom : after.top - before.top,
    };
    next = moveItems(next, [id], [id], by.x, by.y);
  }
  return next;
}

function span(rects: readonly Rect[]): { top: number; bottom: number } {
  return {
    top: Math.min(...rects.map((r) => r.y)),
    bottom: Math.max(...rects.map((r) => r.y + r.h)),
  };
}

/**
 * Opens or closes a lane. What stands around it moves apart or closes up, so that opening and
 * closing again changes nothing. On closing it stays if things would end up on each other.
 */
export function openLane(g: Graph, cat: Catalogue, laneId: string, open: boolean): Graph {
  const lane = g.lanes[laneId];
  if (lane?.collapsed !== open) return g;
  const turned = setCollapsed(g, laneId, !open);
  const now = turned.lanes[laneId];
  if (!now) return g;
  const shifted = shiftAround(turned, cat, laneId, laneRect(lane), laneRect(now));
  const scope = lane.parent;
  if (!open && overlaps(shifted, cat, scope) > overlaps(turned, cat, scope)) return turned;
  return settleLanes(shifted, cat);
}

/** How many pairs of items in a scope lie on each other. */
function overlaps(g: Graph, cat: Catalogue, scope: string | null): number {
  const items = placedIn(g, cat, scope);
  let n = 0;
  items.forEach((a, i) => {
    for (const b of items.slice(i + 1)) if (intersects(a.rect, b.rect)) n++;
  });
  return n;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}
