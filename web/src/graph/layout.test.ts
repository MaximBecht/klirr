import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import { GRID, itemRect, jackPosition, laneRect } from './geometry';
import { groupIntoLane, setCollapsed } from './lanes';
import { autoLayout } from './layout';
import { itemsIn } from './model';
import { moveItems, placeItems } from './ops';
import type { Graph, Rect } from './types';

const RECT = { x: 0, y: 0, w: 400, h: 200 };

function tidy(b: Builder, g = b.graph): Graph {
  const l = autoLayout(g, b.cat);
  return placeItems(g, l.nodes, l.lanes);
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** No two items of one scope overlap, at any level; every item sits inside its open lane. */
function expectClean(b: Builder, g: Graph): void {
  const scopes = [null, ...Object.keys(g.lanes)];
  for (const scope of scopes) {
    const { nodes, lanes } = itemsIn(g, scope);
    const rects = [...nodes, ...lanes].map((i) => itemRect(g, b.cat, i.id) as Rect);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(overlaps(rects[i] as Rect, rects[j] as Rect), `overlap in ${scope}`).toBe(false);
      }
    }
    const lane = scope === null ? null : g.lanes[scope];
    if (lane && !lane.collapsed) {
      const box = laneRect(lane);
      for (const r of rects) {
        expect(r.x >= box.x && r.y >= box.y).toBe(true);
        expect(r.x + r.w <= box.x + box.w && r.y + r.h <= box.y + box.h).toBe(true);
      }
    }
  }
  for (const n of Object.values(g.nodes)) {
    expect(Math.abs(n.x % GRID)).toBe(0);
    expect(Math.abs(n.y % GRID)).toBe(0);
  }
}

/** A messy rig: a chain in reverse order, a split with two branches, a loose pedal. */
function messy(b: Builder) {
  const ids = {
    i: b.node('input'),
    o: b.node('output'),
    amp: b.node('amp-a'),
    s: b.node('split'),
    m: b.node('mix'),
    a: b.node('drive'),
    z: b.node('drive'),
    loose: b.node('stereo-delay'),
  };
  b.chain(ids.i, ids.s);
  b.wire({ id: ids.s, port: 'out_a' }, ids.a);
  b.wire({ id: ids.s, port: 'out_b' }, ids.z);
  b.wire(ids.a, ids.m);
  b.wire(ids.z, { id: ids.m, port: 'in2' });
  b.chain(ids.m, ids.amp, ids.o);
  // Scatter: backwards, overlapping.
  b.graph = moveItems(b.graph, [ids.i], [], 2000, 300);
  b.graph = moveItems(b.graph, [ids.amp], [], -900, 40);
  return ids;
}

describe('auto-align', () => {
  it('lays a chain out left to right in signal order, in one straight row', () => {
    const b = new Builder();
    const [i, d, amp, o] = [
      b.node('output'),
      b.node('amp-a'),
      b.node('drive'),
      b.node('input'),
    ].reverse() as [string, string, string, string];
    b.chain(i, d, amp, o);
    const g = tidy(b);
    const xs = [i, d, amp, o].map((id) => g.nodes[id]?.x ?? NaN);
    expect([...xs].sort((p, q) => p - q)).toEqual(xs);
    // Jacks line up, so every cable runs straight.
    for (const c of Object.values(g.cables)) {
      expect(jackPosition(g, b.cat, c.from)?.y).toBe(jackPosition(g, b.cat, c.to)?.y);
    }
    expectClean(b, g);
  });

  it('untangles a split: branches in separate rows, out_a above out_b', () => {
    const b = new Builder();
    const ids = messy(b);
    const g = tidy(b);
    expectClean(b, g);
    const y = (id: string) => g.nodes[id]?.y ?? NaN;
    const x = (id: string) => g.nodes[id]?.x ?? NaN;
    expect(y(ids.a)).toBeLessThan(y(ids.z));
    expect(x(ids.a)).toBe(x(ids.z));
    expect(x(ids.i)).toBeLessThan(x(ids.s));
    expect(x(ids.m)).toBeLessThan(x(ids.amp));
    // The pedal without cables is parked underneath.
    const lowest = Math.max(
      ...Object.values(g.nodes)
        .filter((n) => n.id !== ids.loose)
        .map((n) => n.y),
    );
    expect(y(ids.loose)).toBeGreaterThan(lowest);
  });

  it('lines up chains that meet, also one that starts later', () => {
    const b = new Builder();
    const [i, d1, d2, m, o] = ['input', 'drive', 'amp-a', 'mix', 'output'].map((t) => b.node(t));
    // Nothing comes before these: one feeds the other, and that the mixer.
    const [first, last] = [b.node('drive'), b.node('amp-a')];
    if (!i || !d1 || !d2 || !m || !o) throw new Error();
    b.chain(i, d1, d2, m, o);
    b.wire(first, last);
    b.wire(last, { id: m, port: 'in2' });
    const g = tidy(b);
    expectClean(b, g);
    const x = (id: string) => g.nodes[id]?.x;
    expect(x(first)).toBe(x(d1));
    expect(x(last)).toBe(x(d2));
    expect(tidy(b, g)).toEqual(g);
  });

  it('is deterministic and settles: tidying twice changes nothing', () => {
    const b = new Builder();
    messy(b);
    const once = tidy(b);
    expect(tidy(b)).toEqual(once);
    expect(tidy(b, once)).toEqual(once);
  });

  it('stacks separate chains in the order they were drawn', () => {
    const b = new Builder();
    const [i1, o1, i2, o2] = [b.node('input'), b.node('output'), b.node('input'), b.node('output')];
    b.wire(i1, o1);
    b.wire(i2, o2);
    b.graph = moveItems(b.graph, [i2, o2], [], 0, -500);
    const g = tidy(b);
    expect(g.nodes[i2]?.y).toBeLessThan(g.nodes[i1]?.y ?? NaN);
    expectClean(b, g);
  });

  it('lays out lanes inside out and keeps their contents inside', () => {
    const b = new Builder();
    const ids = messy(b);
    const inner = groupIntoLane(b.graph, b.cat, b.ids, [ids.a], [], 'A', RECT);
    if (!inner.ok) throw new Error();
    const outer = groupIntoLane(
      inner.graph,
      b.cat,
      b.ids,
      [ids.s, ids.z, ids.m],
      [inner.lane],
      'B',
      RECT,
    );
    if (!outer.ok) throw new Error();
    const g = tidy(b, outer.graph);
    expectClean(b, g);
    // The outer lane sits between the input and the amp.
    const lane = g.lanes[outer.lane];
    expect(lane && lane.x).toBeGreaterThan(g.nodes[ids.i]?.x ?? NaN);
    expect(lane && lane.x + lane.w).toBeLessThan(g.nodes[ids.amp]?.x ?? NaN);
  });

  it('treats a closed lane as its compact block', () => {
    const b = new Builder();
    const ids = messy(b);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [ids.s, ids.a, ids.z, ids.m], [], 'Fx', RECT);
    if (!r.ok) throw new Error();
    const g = tidy(b, setCollapsed(r.graph, r.lane, true));
    expectClean(b, g);
    const lane = g.lanes[r.lane];
    const amp = g.nodes[ids.amp];
    if (!lane || !amp) throw new Error();
    // The amp follows right after the closed block, not after the open lane's width.
    expect(amp.x - (laneRect(lane).x + laneRect(lane).w)).toBe(4 * GRID);
  });

  it('keeps the graph where it was', () => {
    const b = new Builder();
    messy(b);
    b.graph = moveItems(b.graph, Object.keys(b.graph.nodes), [], 5000, 3000);
    const corner = (g: Graph) => ({
      x: Math.min(...Object.values(g.nodes).map((n) => n.x)),
      y: Math.min(...Object.values(g.nodes).map((n) => n.y)),
    });
    const before = corner(b.graph);
    const after = corner(tidy(b));
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(GRID / 2);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(GRID / 2);
  });
});
