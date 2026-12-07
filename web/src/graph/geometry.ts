// Where things are: node and lane bounds, jack positions, hit tests, cable curves. World
// coordinates throughout; the canvas maps them to the screen.

import { activeParams, type Catalogue, type NodeTypeDef } from './catalogue';
import { nodePorts } from './model';
import type { Dir, End, Graph, GraphNode, Lane, Point, Rect, Size } from './types';

/** Positions snap to this grid. */
export const GRID = 16;
/** Height of a node's title bar. */
export const NODE_HEADER = 32;
/** Height of a lane's title bar. */
export const LANE_HEADER = 32;
/** Space between a lane's top or bottom edge and its contents. */
export const LANE_PAD = 32;
/** Space between a lane's sides and its contents: room for the jacks and their cables. */
export const LANE_SIDE = 96;
/** Smallest size of an open lane. */
export const MIN_LANE: Readonly<Size> = { w: 256, h: 160 };
/**
 * How far below an open lane's top its contents start. Its jacks are level with those of a
 * node there, and that is where the lane's block is when it closes: its jacks stay put.
 */
export const LANE_LEAD = LANE_HEADER + LANE_PAD;
/** Vertical distance between two jacks on one side. */
export const JACK_SPACING = 32;
/** How far inside the lane's edge the inner face of a lane jack sits. */
export const LANE_JACK_INSET = 32;
/** Width of a closed lane. */
export const COLLAPSED_LANE_W = 192;

const KNOB_W = 56;
const KNOB_H = 72;

const WIDTH: Record<NodeTypeDef['category'], number> = {
  input: 128,
  output: 128,
  amp: 256,
  pedal: 144,
  cab: 160,
  utility: 112,
  analyzer: 240,
};

export function snap(v: number): number {
  return Math.round(v / GRID) * GRID;
}

/** Size of a node's face. A type can fix its own; otherwise it follows its knobs and jacks. */
export function nodeSize(g: Graph, cat: Catalogue, node: GraphNode): Size {
  const def = cat.get(node.type);
  if (def?.size) return typeof def.size === 'function' ? def.size(node.config) : def.size;
  const ports = nodePorts(g, cat, node);
  const perSide = Math.max(
    1,
    ports.filter((p) => p.dir === 'in').length,
    ports.filter((p) => p.dir === 'out').length,
  );
  const w = def ? WIDTH[def.category] : 144;
  const perRow = Math.max(1, Math.floor((w - 16) / KNOB_W));
  const rows = def ? Math.ceil(activeParams(def, node.config).length / perRow) : 0;
  const footswitch = def?.category === 'pedal' ? 40 : 0;
  const h = Math.max(
    NODE_HEADER + rows * KNOB_H + footswitch + 16,
    NODE_HEADER + perSide * JACK_SPACING + 8,
    96,
  );
  return { w, h: Math.ceil(h / GRID) * GRID };
}

/** Whether a lane or node is out of sight because a lane around it is closed. */
export function isHidden(g: Graph, id: string): boolean {
  const seen = new Set<string>();
  let lane = g.nodes[id]?.lane ?? g.lanes[id]?.parent ?? null;
  while (lane !== null && !seen.has(lane)) {
    const l = g.lanes[lane];
    if (!l) return false;
    if (l.collapsed) return true;
    seen.add(lane);
    lane = l.parent;
  }
  return false;
}

/** The height a lane needs for its jacks, when closed; `LANE_LEAD` more when open. */
export function laneJacksHeight(lane: Lane): number {
  const perSide = Math.max(
    1,
    lane.jacks.filter((j) => j.dir === 'in').length,
    lane.jacks.filter((j) => j.dir === 'out').length,
  );
  return LANE_HEADER + perSide * JACK_SPACING + GRID;
}

/** A lane's bounds as drawn: the full area when open, a compact block when closed. */
export function laneRect(lane: Lane): Rect {
  if (!lane.collapsed) return { x: lane.x, y: lane.y, w: lane.w, h: lane.h };
  return {
    x: lane.x,
    y: lane.y + LANE_LEAD,
    w: COLLAPSED_LANE_W,
    h: laneJacksHeight(lane),
  };
}

/** Bounds of a node or lane as drawn; null for an unknown id. */
export function itemRect(g: Graph, cat: Catalogue, id: string): Rect | null {
  const n = g.nodes[id];
  if (n) return { x: n.x, y: n.y, ...nodeSize(g, cat, n) };
  const l = g.lanes[id];
  return l ? laneRect(l) : null;
}

/** Where a jack sits: on a node's left (inputs) or right (outputs) edge, likewise for lanes. */
export function jackPosition(g: Graph, cat: Catalogue, end: End): Point | null {
  const node = g.nodes[end.id];
  if (node) {
    const ports = nodePorts(g, cat, node);
    const port = ports.find((p) => p.id === end.port);
    if (!port) return null;
    const i = ports.filter((p) => p.dir === port.dir).indexOf(port);
    const { w } = nodeSize(g, cat, node);
    return {
      x: port.dir === 'in' ? node.x : node.x + w,
      y: node.y + NODE_HEADER + JACK_SPACING * (i + 0.5),
    };
  }
  const lane = g.lanes[end.id];
  const jack = lane?.jacks.find((j) => j.id === end.port);
  if (!lane || !jack) return null;
  const row = lane.jacks.filter((j) => j.dir === jack.dir).indexOf(jack);
  return laneJackPosition(lane, jack.dir, row, end.inner === true);
}

/** Where the jack in a row of a lane's side is, or would be. */
export function laneJackPosition(lane: Lane, dir: Dir, row: number, inner: boolean): Point {
  const r = laneRect(lane);
  const inset = inner ? LANE_JACK_INSET : 0;
  return {
    x: dir === 'in' ? r.x + inset : r.x + r.w - inset,
    y: lane.y + LANE_LEAD + LANE_HEADER + JACK_SPACING * (row + 0.5),
  };
}

/** Every jack that can be seen (and so plugged into), with its position. */
export function visibleJacks(g: Graph, cat: Catalogue): { end: End; at: Point }[] {
  const out: { end: End; at: Point }[] = [];
  const add = (end: End) => {
    const at = jackPosition(g, cat, end);
    if (at) out.push({ end, at });
  };
  for (const n of Object.values(g.nodes)) {
    if (isHidden(g, n.id)) continue;
    for (const p of nodePorts(g, cat, n)) add({ id: n.id, port: p.id });
  }
  for (const l of Object.values(g.lanes)) {
    if (isHidden(g, l.id)) continue;
    for (const j of l.jacks) {
      add({ id: l.id, port: j.id });
      if (!l.collapsed) add({ id: l.id, port: j.id, inner: true });
    }
  }
  return out;
}

/** The nearest visible jack within `radius` of `p` (the magnet when plugging a cable). */
export function jackAt(
  g: Graph,
  cat: Catalogue,
  p: Point,
  radius: number,
  accept: (end: End) => boolean = () => true,
): End | null {
  let best: End | null = null;
  let bestD = radius * radius;
  for (const { end, at } of visibleJacks(g, cat)) {
    const d = (at.x - p.x) ** 2 + (at.y - p.y) ** 2;
    if (d <= bestD && accept(end)) {
      best = end;
      bestD = d;
    }
  }
  return best;
}

export function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function inside(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

/** Nesting depth used for drawing order: deeper lanes and nodes are on top. */
function depthOf(g: Graph, id: string): number {
  let d = 0;
  const seen = new Set<string>();
  for (let l = g.nodes[id]?.lane ?? g.lanes[id]?.parent ?? null; l !== null && !seen.has(l);) {
    seen.add(l);
    d++;
    l = g.lanes[l]?.parent ?? null;
  }
  return d;
}

/** The topmost item under `p`: a node before the lane it sits in, inner lanes before outer. */
export function itemAt(
  g: Graph,
  cat: Catalogue,
  p: Point,
): { kind: 'node' | 'lane'; id: string } | null {
  const nodes = Object.values(g.nodes)
    .filter((n) => !isHidden(g, n.id) && contains({ x: n.x, y: n.y, ...nodeSize(g, cat, n) }, p))
    .sort((a, b) => depthOf(g, b.id) - depthOf(g, a.id));
  const node = nodes[0];
  if (node) return { kind: 'node', id: node.id };
  const lanes = Object.values(g.lanes)
    .filter((l) => !isHidden(g, l.id) && contains(laneRect(l), p))
    .sort((a, b) => depthOf(g, b.id) - depthOf(g, a.id));
  const lane = lanes[0];
  return lane ? { kind: 'lane', id: lane.id } : null;
}

/** The innermost open lane under `p` (where a dropped node lands); null for the top level. */
export function laneAt(g: Graph, p: Point, except: ReadonlySet<string> = new Set()): string | null {
  const lanes = Object.values(g.lanes)
    .filter((l) => !l.collapsed && !except.has(l.id) && !isHidden(g, l.id))
    .filter((l) => contains(laneRect(l), p))
    .sort((a, b) => depthOf(g, b.id) - depthOf(g, a.id));
  return lanes[0]?.id ?? null;
}

/** Box selection: nodes the box touches, lanes it holds whole. */
export function itemsInRect(
  g: Graph,
  cat: Catalogue,
  box: Rect,
): { nodes: string[]; lanes: string[] } {
  return {
    nodes: Object.values(g.nodes)
      .filter((n) => !isHidden(g, n.id))
      .filter((n) => intersects({ x: n.x, y: n.y, ...nodeSize(g, cat, n) }, box))
      .map((n) => n.id),
    lanes: Object.values(g.lanes)
      .filter((l) => !isHidden(g, l.id) && inside(laneRect(l), box))
      .map((l) => l.id),
  };
}

/** Bounds around every visible item (for "frame all"); null for an empty graph. */
export function graphBounds(g: Graph, cat: Catalogue): Rect | null {
  const rects = [
    ...Object.values(g.nodes)
      .filter((n) => !isHidden(g, n.id))
      .map((n) => ({ x: n.x, y: n.y, ...nodeSize(g, cat, n) })),
    ...Object.values(g.lanes)
      .filter((l) => !isHidden(g, l.id))
      .map(laneRect),
  ];
  return unionRect(rects);
}

export function unionRect(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ── Cables ─────────────────────────────────────────────────────────────────────

/** A cubic Bézier: start, two control points, end. */
export type Cubic = readonly [Point, Point, Point, Point];

/**
 * The resting shape of a cable from an output at `a` to an input at `b`: it leaves and
 * enters its jacks horizontally and sags under its own weight, more the longer it is.
 * (The canvas animates around this shape; hit tests use it.)
 */
export function cableCurve(a: Point, b: Point): Cubic {
  const dx = b.x - a.x;
  const dist = Math.hypot(dx, b.y - a.y);
  // Short cables reach less, or they would kink; ones that run backwards more, to turn round.
  const least = dx < 0 ? Math.min(120, 48 - dx) : Math.min(48, dist / 2);
  const reach = Math.max(least, Math.abs(dx) * 0.4);
  const sag = Math.min(96, dist * 0.18);
  return [a, { x: a.x + reach, y: a.y + sag }, { x: b.x - reach, y: b.y + sag }, b];
}

export function cubicPoint(c: Cubic, t: number): Point {
  const u = 1 - t;
  const [p0, p1, p2, p3] = c;
  const k0 = u * u * u;
  const k1 = 3 * u * u * t;
  const k2 = 3 * u * t * t;
  const k3 = t * t * t;
  return {
    x: k0 * p0.x + k1 * p1.x + k2 * p2.x + k3 * p3.x,
    y: k0 * p0.y + k1 * p1.y + k2 * p2.y + k3 * p3.y,
  };
}

/** Distance from `p` to a polyline. */
export function distanceToPolyline(points: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
    best = Math.min(best, Math.hypot(a.x + t * vx - p.x, a.y + t * vy - p.y));
  }
  return best;
}

/** The cable closest to `p`, within `tolerance`, among the visible ones. */
export function cableNear(g: Graph, cat: Catalogue, p: Point, tolerance: number): string | null {
  let best: string | null = null;
  let bestD = tolerance;
  for (const c of Object.values(g.cables)) {
    const a = jackPosition(g, cat, c.from);
    const b = jackPosition(g, cat, c.to);
    if (!a || !b || isEndHidden(g, c.from) || isEndHidden(g, c.to)) continue;
    const curve = cableCurve(a, b);
    const points = Array.from({ length: 25 }, (_, i) => cubicPoint(curve, i / 24));
    const d = distanceToPolyline(points, p);
    if (d <= bestD) {
      best = c.id;
      bestD = d;
    }
  }
  return best;
}

/** Whether a cable end is out of sight (inside a closed lane, or a closed lane's inner face). */
export function isEndHidden(g: Graph, end: End): boolean {
  if (isHidden(g, end.id)) return true;
  return end.inner === true && g.lanes[end.id]?.collapsed === true;
}
