import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import {
  addLaneJack,
  createLane,
  groupIntoLane,
  moveIntoLane,
  removeLaneJack,
  renameLane,
  ungroupLane,
} from './lanes';
import { laneDepth } from './model';
import { checkCable, removeItems } from './ops';
import { flatten } from './order';
import { MAX_LANE_DEPTH } from './types';

const RECT = { x: 0, y: 0, w: 400, h: 200 };

function lane(b: Builder, parent: string | null = null): string {
  const r = createLane(b.graph, b.ids, { name: 'Lane', parent, rect: RECT });
  if (!r.ok) throw new Error(r.reason);
  b.graph = r.graph;
  return r.lane;
}

/** Input → drive → amp → drive → output, returning the ids. */
function rig(b: Builder) {
  const ids = [
    b.node('input'),
    b.node('drive'),
    b.node('amp-a'),
    b.node('drive'),
    b.node('output'),
  ] as const;
  b.chain(...ids);
  return ids;
}

describe('lanes', () => {
  it('nest only so deep', () => {
    const b = new Builder();
    let parent: string | null = null;
    for (let d = 0; d < MAX_LANE_DEPTH; d++) parent = lane(b, parent);
    expect(laneDepth(b.graph, parent)).toBe(MAX_LANE_DEPTH);
    const r = createLane(b.graph, b.ids, { name: 'x', parent, rect: RECT });
    expect(r).toEqual({ ok: false, reason: 'limit' });
  });

  it('clean their names', () => {
    const b = new Builder();
    const l = lane(b);
    expect(renameLane(b.graph, l, '  Lead   chain ').lanes[l]?.name).toBe('Lead chain');
    expect(renameLane(b.graph, l, '   ')).toBe(b.graph);
  });

  it('keep cables in their own lane: across an edge only through a jack', () => {
    const b = new Builder();
    const l = lane(b);
    const i = b.node('input');
    const d = b.node('drive', l);
    const direct = checkCable(b.graph, b.cat, { id: i, port: 'out' }, { id: d, port: 'in' });
    expect(direct).toEqual({ ok: false, reason: 'scope' });
    const j = addLaneJack(b.graph, l, 'in');
    if (!j.ok) throw new Error();
    b.graph = j.graph;
    b.wire(i, { id: l, port: j.jack });
    b.wire({ id: l, port: j.jack, inner: true }, d);
    expect(Object.keys(b.graph.cables)).toHaveLength(2);
  });

  it('number new jacks and drop cables with a removed jack', () => {
    const b = new Builder();
    const l = lane(b);
    const ids: string[] = [];
    for (let k = 0; k < 3; k++) {
      const r = addLaneJack(b.graph, l, 'in');
      if (!r.ok) throw new Error();
      b.graph = r.graph;
      ids.push(r.jack);
    }
    expect(ids).toEqual(['in', 'in2', 'in3']);
    expect(b.graph.lanes[l]?.jacks.map((j) => j.label)).toEqual(['In', 'In 2', 'In 3']);
    const d = b.node('drive', l);
    b.wire(b.node('input'), { id: l, port: 'in2' });
    b.wire({ id: l, port: 'in2', inner: true }, d);
    const g = removeLaneJack(b.graph, l, 'in2');
    expect(g.cables).toEqual({});
    expect(g.lanes[l]?.jacks.map((j) => j.id)).toEqual(['in', 'in3']);
  });
});

describe('grouping', () => {
  it('packs part of a chain and keeps the signal flowing through new jacks', () => {
    const b = new Builder();
    const [, d1, amp] = rig(b);
    const before = flatten(b.graph, b.cat);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d1, amp], [], 'Front', RECT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const g = r.graph;
    expect(g.nodes[d1]?.lane).toBe(r.lane);
    expect(g.nodes[amp]?.lane).toBe(r.lane);
    expect(g.lanes[r.lane]?.jacks.map((j) => [j.id, j.dir])).toEqual([
      ['in', 'in'],
      ['out', 'out'],
    ]);
    expect(Object.keys(g.cables)).toHaveLength(6);
    expect(flatten(g, b.cat)).toEqual(before);
  });

  it('refuses items from different lanes', () => {
    const b = new Builder();
    const l = lane(b);
    const a = b.node('drive');
    const c = b.node('drive', l);
    expect(groupIntoLane(b.graph, b.cat, b.ids, [a, c], [], 'x', RECT).ok).toBe(false);
  });

  it('can be undone by ungrouping, with the same signal path', () => {
    const b = new Builder();
    const [, d1, amp] = rig(b);
    const before = flatten(b.graph, b.cat);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d1, amp], [], 'Front', RECT);
    if (!r.ok) throw new Error();
    const g = ungroupLane(r.graph, b.ids, r.lane);
    expect(g.lanes).toEqual({});
    expect(Object.keys(g.cables)).toHaveLength(4);
    expect(flatten(g, b.cat)).toEqual(before);
  });

  it('nests: grouping lanes into a lane keeps everything connected', () => {
    const b = new Builder();
    const [, d1, amp, d2] = rig(b);
    const before = flatten(b.graph, b.cat);
    const inner = groupIntoLane(b.graph, b.cat, b.ids, [d1], [], 'A', RECT);
    if (!inner.ok) throw new Error();
    const outer = groupIntoLane(inner.graph, b.cat, b.ids, [amp, d2], [inner.lane], 'B', RECT);
    if (!outer.ok) throw new Error();
    expect(outer.graph.lanes[inner.lane]?.parent).toBe(outer.lane);
    expect(flatten(outer.graph, b.cat)).toEqual(before);
    // Ungrouping the outer lane leaves the inner one, still connected.
    const g = ungroupLane(outer.graph, b.ids, outer.lane);
    expect(g.lanes[inner.lane]?.parent).toBeNull();
    expect(flatten(g, b.cat)).toEqual(before);
  });

  it('ungroups a pass-through lane into one cable', () => {
    const b = new Builder();
    const [i, o] = [b.node('input'), b.node('output')];
    const l = lane(b);
    const ji = addLaneJack(b.graph, l, 'in');
    if (!ji.ok) throw new Error();
    const jo = addLaneJack(ji.graph, l, 'out');
    if (!jo.ok) throw new Error();
    b.graph = jo.graph;
    b.wire(i, { id: l, port: 'in' });
    b.wire({ id: l, port: 'in', inner: true }, { id: l, port: 'out', inner: true });
    b.wire({ id: l, port: 'out' }, o);
    const g = ungroupLane(b.graph, b.ids, l);
    expect(Object.values(g.cables).map((c) => [c.from.id, c.to.id])).toEqual([[i, o]]);
  });
});

describe('moving into lanes', () => {
  it('pulls out cables that would cross a lane edge', () => {
    const b = new Builder();
    const [, , amp] = rig(b);
    const l = lane(b);
    const r = moveIntoLane(b.graph, b.cat, [amp], [], l);
    if (!r.ok) throw new Error();
    expect(r.detached).toHaveLength(2);
    expect(r.graph.nodes[amp]?.lane).toBe(l);
  });

  it('refuses to put a lane inside itself', () => {
    const b = new Builder();
    const outer = lane(b);
    const inner = lane(b, outer);
    expect(moveIntoLane(b.graph, b.cat, [], [outer], inner)).toEqual({
      ok: false,
      reason: 'limit',
    });
  });

  it('removing a lane removes what is inside', () => {
    const b = new Builder();
    const outer = lane(b);
    const inner = lane(b, outer);
    b.node('drive', inner);
    const keep = b.node('drive');
    const g = removeItems(b.graph, [], [outer]);
    expect(Object.keys(g.lanes)).toEqual([]);
    expect(Object.keys(g.nodes)).toEqual([keep]);
  });
});
