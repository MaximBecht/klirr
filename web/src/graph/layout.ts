// Auto-align ("Tidy up"): lays every chain out left to right in signal order, so a tangle of
// cables becomes a readable pedalboard again.
//
// Each lane is laid out on its own, inside out, and then treated as one block by the lane
// around it. Within a scope, items connected by cables form groups (one per chain); each
// group gets columns by signal order (longest path), rows ordered to keep cables from
// crossing, and the groups are stacked top to bottom in the order they were drawn. Items with
// no cable at all are parked in a row underneath. Everything lands on the grid.

import type { Catalogue } from './catalogue';
import { endInfo, itemsIn } from './model';
import {
  GRID,
  LANE_LEAD,
  LANE_PAD,
  LANE_SIDE,
  laneJacksHeight,
  laneRect,
  MIN_LANE,
  nodeSize,
  snap,
} from './geometry';
import type { End, Graph, Point, Rect, Size } from './types';

export interface LayoutOptions {
  /** Space between columns. */
  gapX?: number;
  /** Space between rows of one chain. */
  gapY?: number;
  /** Space between separate chains. */
  groupGap?: number;
}

export interface Layout {
  nodes: Map<string, Point>;
  lanes: Map<string, Rect>;
}

interface Item {
  id: string;
  size: Size;
  /** How much further down its jacks are than a node's. */
  lead: number;
  /** Where it is now: keeps the result close to the user's own arrangement. */
  x: number;
  y: number;
}

interface Edge {
  from: string;
  to: string;
  /** Position of the jacks among their node's outputs and inputs (out_a above out_b). */
  fromPort: number;
  toPort: number;
}

/** Positions in a scope, relative to the scope's content corner. */
interface Local {
  size: Size;
  at: Map<string, Point>;
}

/**
 * New positions for every node and lane. Apply with `placeItems`. The top level keeps its
 * top-left corner where it is now, so the graph does not jump away.
 */
export function autoLayout(g: Graph, cat: Catalogue, opts: LayoutOptions = {}): Layout {
  const gapX = opts.gapX ?? 4 * GRID;
  const gapY = opts.gapY ?? 3 * GRID;
  const groupGap = opts.groupGap ?? 6 * GRID;
  const locals = new Map<string | null, Local>();
  const laneSizes = new Map<string, Size>();

  const measure = (scope: string | null): Local => {
    const { nodes, lanes } = itemsIn(g, scope);
    for (const l of lanes) {
      const inner = measure(l.id);
      laneSizes.set(l.id, {
        w: Math.max(MIN_LANE.w, inner.size.w + 2 * LANE_SIDE),
        h: Math.max(MIN_LANE.h, LANE_LEAD + Math.max(inner.size.h + LANE_PAD, laneJacksHeight(l))),
      });
    }
    const items: Item[] = [
      ...nodes.map((n) => ({ id: n.id, size: nodeSize(g, cat, n), lead: 0, x: n.x, y: n.y })),
      ...lanes.map((l) => {
        const open = laneSizes.get(l.id) ?? MIN_LANE;
        const shown = l.collapsed ? laneRect(l) : open;
        const lead = l.collapsed ? 0 : LANE_LEAD;
        return { id: l.id, size: { w: shown.w, h: shown.h }, lead, x: l.x, y: laneRect(l).y };
      }),
    ];
    const local = layoutScope(items, edgesIn(g, cat, scope), gapX, gapY, groupGap);
    locals.set(scope, local);
    return local;
  };

  const top = measure(null);
  const result: Layout = { nodes: new Map(), lanes: new Map() };
  const { nodes: topNodes, lanes: topLanes } = itemsIn(g, null);
  const corners = [...topNodes, ...topLanes.map(laneRect)];
  const origin = {
    x: corners.length > 0 ? snap(minOf(corners, (c) => c.x)) : 0,
    y: corners.length > 0 ? snap(minOf(corners, (c) => c.y)) : 0,
  };

  const place = (ox: number, oy: number, local: Local) => {
    for (const [id, p] of local.at) {
      const x = ox + p.x;
      // A closed lane's block is drawn below the top of its open bounds.
      const y = oy + p.y - (g.lanes[id]?.collapsed ? LANE_LEAD : 0);
      if (g.nodes[id]) {
        result.nodes.set(id, { x, y });
        continue;
      }
      const size = laneSizes.get(id) ?? MIN_LANE;
      result.lanes.set(id, { x, y, w: size.w, h: size.h });
      const inner = locals.get(id);
      if (inner) place(x + LANE_SIDE, y + LANE_LEAD, inner);
    }
  };
  place(origin.x, origin.y, top);
  return result;
}

/** Cables between items of one scope, as edges between those items. */
function edgesIn(g: Graph, cat: Catalogue, scope: string | null): Edge[] {
  const edges: Edge[] = [];
  const index = (end: End): number => {
    const info = endInfo(g, cat, end);
    if (!info) return 0;
    const node = g.nodes[end.id];
    if (node) {
      const def = cat.get(node.type);
      const ports = def ? def.ports(node.config) : [];
      const p = ports.find((x) => x.id === end.port);
      return p ? ports.filter((x) => x.dir === p.dir).indexOf(p) : 0;
    }
    const lane = g.lanes[end.id];
    const jack = lane?.jacks.find((j) => j.id === end.port);
    return lane && jack ? lane.jacks.filter((j) => j.dir === jack.dir).indexOf(jack) : 0;
  };
  for (const c of Object.values(g.cables)) {
    // Cables on the scope lane's own inner jacks have no item at that end.
    if (c.from.inner || c.to.inner) continue;
    if (endInfo(g, cat, c.from)?.scope !== scope) continue;
    edges.push({ from: c.from.id, to: c.to.id, fromPort: index(c.from), toPort: index(c.to) });
  }
  return edges;
}

function layoutScope(
  items: readonly Item[],
  edges: readonly Edge[],
  gapX: number,
  gapY: number,
  groupGap: number,
): Local {
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const at = new Map<string, Point>();

  // Groups: items joined by cables.
  const parent = new Map(items.map((i) => [i.id, i.id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    parent.set(id, r);
    return r;
  };
  for (const e of edges) parent.set(find(e.from), find(e.to));
  const groups = new Map<string, Item[]>();
  for (const i of items) {
    if (!linked.has(i.id)) continue;
    const r = find(i.id);
    const list = groups.get(r);
    if (list) list.push(i);
    else groups.set(r, [i]);
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      minOf(a, (i) => i.y) - minOf(b, (i) => i.y) || minOf(a, (i) => i.x) - minOf(b, (i) => i.x),
  );

  let y = 0;
  let width = 0;
  for (const group of ordered) {
    const ids = new Set(group.map((i) => i.id));
    const local = layoutGroup(
      group,
      edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
      gapX,
      gapY,
    );
    for (const [id, p] of local.at) at.set(id, { x: p.x, y: p.y + y });
    y += local.size.h + groupGap;
    width = Math.max(width, local.size.w);
  }

  // Items without cables: a row underneath, wrapping at the width of the chains above.
  const loose = items.filter((i) => !linked.has(i.id)).sort((a, b) => a.y - b.y || a.x - b.x);
  const wrap = Math.max(width, 960);
  let x = 0;
  let rowH = 0;
  for (const i of loose) {
    if (x > 0 && x + i.size.w > wrap) {
      x = 0;
      y += rowH + gapY;
      rowH = 0;
    }
    at.set(i.id, { x, y });
    x += i.size.w + gapX;
    rowH = Math.max(rowH, i.size.h);
    width = Math.max(width, x - gapX);
  }
  const height = loose.length > 0 ? y + rowH : Math.max(0, y - groupGap);
  return { size: { w: snapUp(width), h: snapUp(height) }, at };
}

/** Columns by signal order, rows ordered to cut crossings; top-aligned so chains run straight. */
function layoutGroup(
  items: readonly Item[],
  edges: readonly Edge[],
  gapX: number,
  gapY: number,
): Local {
  const preds = new Map<string, Edge[]>();
  const succs = new Map<string, Edge[]>();
  for (const e of edges) {
    append(preds, e.to, e);
    append(succs, e.from, e);
  }

  // Longest-path layers (Kahn's order; on an item-level loop, which a lane used as a
  // send/return can make, the leftmost waiting item goes next).
  const layer = new Map<string, number>();
  const indeg = new Map(items.map((i) => [i.id, preds.get(i.id)?.length ?? 0]));
  const waiting = new Set(items.map((i) => i.id));
  const byX = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
  while (waiting.size > 0) {
    const next =
      byX.find((i) => waiting.has(i.id) && (indeg.get(i.id) ?? 0) === 0) ??
      byX.find((i) => waiting.has(i.id));
    if (!next) break;
    waiting.delete(next.id);
    const l = Math.max(
      0,
      ...(preds.get(next.id) ?? [])
        .filter((e) => layer.has(e.from))
        .map((e) => (layer.get(e.from) ?? 0) + 1),
    );
    layer.set(next.id, l);
    for (const e of succs.get(next.id) ?? []) indeg.set(e.to, (indeg.get(e.to) ?? 1) - 1);
  }

  startLate(items, layer, preds, succs);

  const byLayer = new Map<number, Item[]>();
  for (const i of items) append(byLayer, layer.get(i.id) ?? 0, i);
  const columns = [...byLayer.entries()].sort((a, b) => a[0] - b[0]).map(([, col]) => col);
  for (const col of columns) col.sort((a, b) => a.y - b.y || a.x - b.x);

  // Barycentre sweeps: order each column by where its neighbours sit.
  const rank = new Map<string, number>();
  const setRanks = () => {
    for (const col of columns) col.forEach((i, r) => rank.set(i.id, r));
  };
  setRanks();
  const key = (id: string, along: 'preds' | 'succs'): number | null => {
    const list = (along === 'preds' ? preds : succs).get(id) ?? [];
    const known = list.filter((e) => rank.has(along === 'preds' ? e.from : e.to));
    if (known.length === 0) return null;
    const sum = known.reduce(
      (s, e) =>
        s +
        (along === 'preds'
          ? (rank.get(e.from) ?? 0) + e.fromPort * 0.1
          : (rank.get(e.to) ?? 0) + e.toPort * 0.1),
      0,
    );
    return sum / known.length;
  };
  const sweep = (along: 'preds' | 'succs', cols: Item[][]) => {
    for (const col of cols) {
      const keys = new Map(col.map((i, r) => [i.id, key(i.id, along) ?? r]));
      col.sort((a, b) => (keys.get(a.id) ?? 0) - (keys.get(b.id) ?? 0));
      col.forEach((i, r) => rank.set(i.id, r));
    }
  };
  for (let pass = 0; pass < 4; pass++) {
    sweep('preds', columns.slice(1));
    sweep('succs', columns.slice(0, -1).reverse());
  }

  // Rows: the n-th item of every column shares row n, with its jacks level with the others';
  // a row is as tall as its items need.
  const lead: number[] = [];
  for (const col of columns) col.forEach((i, r) => (lead[r] = Math.max(lead[r] ?? 0, i.lead)));
  const dropOf = (i: Item, r: number) => (lead[r] ?? 0) - i.lead;
  const rowH: number[] = [];
  for (const col of columns) {
    col.forEach((i, r) => (rowH[r] = Math.max(rowH[r] ?? 0, dropOf(i, r) + i.size.h)));
  }
  const rowY: number[] = [];
  let y = 0;
  rowH.forEach((h, r) => {
    rowY[r] = y;
    y += h + gapY;
  });
  const at = new Map<string, Point>();
  let x = 0;
  for (const col of columns) {
    const w = Math.max(...col.map((i) => i.size.w));
    col.forEach((i, r) => at.set(i.id, { x, y: (rowY[r] ?? 0) + dropOf(i, r) }));
    x += snapUp(w) + gapX;
  }
  return { size: { w: Math.max(0, x - gapX), h: Math.max(0, y - gapY) }, at };
}

/**
 * Moves what nothing comes before (a sample player with nothing plugged in, say) next to what it
 * feeds, and what follows on it along: so that chains that meet in a mixer line up, although some
 * start later than others.
 */
function startLate(
  items: readonly Item[],
  layer: Map<string, number>,
  preds: ReadonlyMap<string, readonly Edge[]>,
  succs: ReadonlyMap<string, readonly Edge[]>,
): void {
  const first = new Map(layer);
  const at = (id: string) => first.get(id) ?? 0;
  // (Not a cable that runs backwards, on an item-level loop.)
  const isForward = (e: Edge) => at(e.from) < at(e.to);
  const inOrder = items.map((i) => i.id).sort((a, b) => at(a) - at(b));
  /** The last column that each could be in, by what comes after it. */
  const latest = new Map<string, number>();
  for (const id of [...inOrder].reverse()) {
    const after = (succs.get(id) ?? []).filter(isForward);
    latest.set(id, after.length > 0 ? minOf(after, (e) => latest.get(e.to) ?? 0) - 1 : at(id));
  }
  for (const id of inOrder) {
    const before = (preds.get(id) ?? []).filter(isForward).map((e) => layer.get(e.from) ?? 0);
    layer.set(
      id,
      before.length > 0 ? Math.max(at(id), Math.max(...before) + 1) : (latest.get(id) ?? 0),
    );
  }
}

function minOf<T>(list: readonly T[], f: (t: T) => number): number {
  return Math.min(...list.map(f));
}

function snapUp(v: number): number {
  return Math.ceil(v / GRID) * GRID;
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
