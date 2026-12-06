import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import {
  cableCurve,
  cableNear,
  cubicPoint,
  isEndHidden,
  isHidden,
  itemAt,
  itemsInRect,
  jackAt,
  jackPosition,
  laneAt,
  laneRect,
  nodeSize,
} from './geometry';
import { addLaneJack, createLane, setCollapsed } from './lanes';
import { moveItems } from './ops';

function lane(b: Builder, rect = { x: 0, y: 0, w: 800, h: 400 }, parent: string | null = null) {
  const r = createLane(b.graph, b.ids, { name: 'L', parent, rect });
  if (!r.ok) throw new Error();
  b.graph = r.graph;
  return r.lane;
}

describe('geometry', () => {
  it('puts inputs on the left edge and outputs on the right', () => {
    const b = new Builder();
    const amp = b.node('amp-b');
    const n = b.graph.nodes[amp];
    if (!n) throw new Error();
    const { w } = nodeSize(b.graph, b.cat, n);
    const at = (port: string) => jackPosition(b.graph, b.cat, { id: amp, port });
    expect(at('in')?.x).toBe(n.x);
    expect(at('out')?.x).toBe(n.x + w);
    expect(at('return')?.y).toBeGreaterThan(at('in')?.y ?? Infinity);
    expect(at('nope')).toBeNull();
  });

  it('sizes nodes on the grid, tall enough for their jacks', () => {
    const b = new Builder();
    const mix = b.node('mix', null, { inputs: 4 });
    const n = b.graph.nodes[mix];
    if (!n) throw new Error();
    const { h } = nodeSize(b.graph, b.cat, n);
    expect(h % 16).toBe(0);
    const last = jackPosition(b.graph, b.cat, { id: mix, port: 'in4' });
    expect(last && last.y).toBeLessThan(n.y + h);
  });

  it('finds the nearest jack within reach (the magnet)', () => {
    const b = new Builder();
    const d = b.node('drive');
    const p = jackPosition(b.graph, b.cat, { id: d, port: 'out' });
    if (!p) throw new Error();
    expect(jackAt(b.graph, b.cat, { x: p.x + 10, y: p.y - 5 }, 24)).toEqual({ id: d, port: 'out' });
    expect(jackAt(b.graph, b.cat, { x: p.x + 40, y: p.y }, 24)).toBeNull();
    expect(jackAt(b.graph, b.cat, p, 24, (e) => e.port !== 'out')).toBeNull();
  });

  it('gives lane jacks an outer and an inner face; a closed lane hides the inner one', () => {
    const b = new Builder();
    const l = lane(b);
    const r = addLaneJack(b.graph, l, 'in');
    if (!r.ok) throw new Error();
    b.graph = r.graph;
    const outer = jackPosition(b.graph, b.cat, { id: l, port: 'in' });
    const inner = jackPosition(b.graph, b.cat, { id: l, port: 'in', inner: true });
    expect(outer?.x).toBe(0);
    expect(inner?.x).toBeGreaterThan(0);
    const closed = setCollapsed(b.graph, l, true);
    expect(isEndHidden(closed, { id: l, port: 'in', inner: true })).toBe(true);
    expect(isEndHidden(closed, { id: l, port: 'in' })).toBe(false);
    const closedLane = closed.lanes[l];
    expect(closedLane && laneRect(closedLane).w).toBeLessThan(800);
  });

  it('picks the topmost item: nodes over lanes, inner lanes over outer', () => {
    const b = new Builder();
    const outer = lane(b);
    const inner = lane(b, { x: 100, y: 100, w: 400, h: 200 }, outer);
    const d = b.node('drive', inner);
    b.graph = moveItems(b.graph, [d], [], 200 - (b.graph.nodes[d]?.x ?? 0), 150);
    expect(itemAt(b.graph, b.cat, { x: 210, y: 160 })).toEqual({ kind: 'node', id: d });
    expect(itemAt(b.graph, b.cat, { x: 110, y: 110 })).toEqual({ kind: 'lane', id: inner });
    expect(itemAt(b.graph, b.cat, { x: 10, y: 10 })).toEqual({ kind: 'lane', id: outer });
    expect(itemAt(b.graph, b.cat, { x: -10, y: -10 })).toBeNull();
    expect(laneAt(b.graph, { x: 110, y: 110 })).toBe(inner);
    expect(laneAt(b.graph, { x: 110, y: 110 }, new Set([inner]))).toBe(outer);
    // A closed lane hides what is inside it.
    const closed = setCollapsed(b.graph, outer, true);
    expect(isHidden(closed, d)).toBe(true);
    expect(itemAt(closed, b.cat, { x: 210, y: 160 })).toBeNull();
  });

  it('box-selects nodes it touches and lanes it holds whole', () => {
    const b = new Builder();
    const l = lane(b, { x: 0, y: 0, w: 300, h: 300 });
    const d = b.node('drive');
    const n = b.graph.nodes[d];
    if (!n) throw new Error();
    const box = { x: n.x + 5, y: n.y + 5, w: 10, h: 10 };
    expect(itemsInRect(b.graph, b.cat, box)).toEqual({ nodes: [d], lanes: [] });
    const all = itemsInRect(b.graph, b.cat, { x: -10, y: -10, w: 5000, h: 5000 });
    expect(all.lanes).toEqual([l]);
  });

  it('sags cables and finds the one under the pointer', () => {
    const curve = cableCurve({ x: 0, y: 0 }, { x: 400, y: 0 });
    expect(cubicPoint(curve, 0.5).y).toBeGreaterThan(0);
    expect(cubicPoint(curve, 0)).toEqual({ x: 0, y: 0 });
    // A short one does not kink: it runs forwards all the way.
    const short = cableCurve({ x: 0, y: 0 }, { x: 64, y: 0 });
    const xs = Array.from({ length: 25 }, (_, i) => cubicPoint(short, i / 24).x);
    expect(xs).toEqual(xs.toSorted((p, q) => p - q));

    const b = new Builder();
    const [x, y] = [b.node('drive'), b.node('drive')];
    const c = b.wire(x, y);
    const a = jackPosition(b.graph, b.cat, { id: x, port: 'out' });
    const z = jackPosition(b.graph, b.cat, { id: y, port: 'in' });
    if (!a || !z) throw new Error();
    const mid = cubicPoint(cableCurve(a, z), 0.5);
    expect(cableNear(b.graph, b.cat, mid, 6)).toBe(c);
    expect(cableNear(b.graph, b.cat, { x: mid.x, y: mid.y + 200 }, 6)).toBeNull();
  });
});
