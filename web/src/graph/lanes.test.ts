import { describe, expect, it } from 'vitest';
import type { Catalogue } from './catalogue';
import { graphFromDocument, graphToDocument } from './document';
import { Builder } from './fixtures.test-util';
import {
  addLaneJack,
  connectAcross,
  createLane,
  dropSpareJacks,
  groupIntoLane,
  moveIntoLane,
  removeLaneJack,
  removeSpareJacks,
  renameLane,
  renameLaneJack,
  ungroupLane,
} from './lanes';
import { cableAt, laneDepth, nodePorts } from './model';
import { checkCable, removeItems } from './ops';
import { flatten, resolveCables } from './order';
import { MAX_LANE_DEPTH, type End, type Graph } from './types';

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

/** Every connection between nodes, whichever lanes they are in. */
const sound = (g: Graph, cat: Catalogue) =>
  resolveCables(g, cat)
    .map((c) => JSON.stringify(c))
    .sort();

function raise(): never {
  throw new Error();
}

describe('cables across edges', () => {
  it('get the jacks they need, at every edge on their way', () => {
    const b = new Builder();
    const [a, other] = [lane(b), lane(b)];
    const inA = lane(b, a);
    const from = b.node('drive', inA);
    const to = b.node('amp-a', other);
    const ends = [
      { id: to, port: 'in' },
      { id: from, port: 'out' },
    ] as const; // in either order
    const r = connectAcross(b.graph, b.cat, b.ids, ...ends);
    if (!r.ok) throw new Error(r.reason);
    const jacks = Object.values(r.graph.lanes).map((l) => l.jacks.map((j) => [j.id, j.auto]));
    expect(jacks).toEqual([[['out', true]], [['in', true]], [['out', true]]]);
    expect(resolveCables(r.graph, b.cat)).toEqual([
      { from: { node: from, port: 'out' }, to: { node: to, port: 'in' } },
    ]);
    // Without the cable they are of no use.
    const unplugged = { ...r.graph, cables: {} };
    expect(Object.values(dropSpareJacks(unplugged).lanes).flatMap((l) => l.jacks)).toEqual([]);
    expect(dropSpareJacks(r.graph)).toBe(r.graph);
  });

  it('take a jack that is spare before a new one', () => {
    const b = new Builder();
    const l = lane(b);
    const added = addLaneJack(b.graph, l, 'out');
    if (!added.ok) throw new Error();
    b.graph = added.graph;
    const [x, y] = [b.node('drive', l), b.node('drive', l)];
    for (const id of [x, y]) {
      const ends = [
        { id, port: 'out' },
        { id: b.node('drive'), port: 'in' },
      ] as const;
      const r = connectAcross(b.graph, b.cat, b.ids, ...ends);
      if (!r.ok) throw new Error(r.reason);
      b.graph = r.graph;
    }
    expect(b.graph.lanes[l]?.jacks.map((j) => [j.label, j.auto])).toEqual([
      ['Out', undefined],
      ['Out 2', true],
    ]);
    // The user's own stays when it is spare again; so does one that got a name.
    const named = { ...renameLaneJack(b.graph, l, 'out2', 'Dry'), cables: {} };
    expect(dropSpareJacks(named)).toBe(named);
    const spare = { ...b.graph, cables: {} };
    expect(dropSpareJacks(spare).lanes[l]?.jacks.map((j) => j.label)).toEqual(['Out']);
    expect(removeSpareJacks(spare, l).lanes[l]?.jacks).toEqual([]);
    expect(removeSpareJacks(b.graph, l)).toBe(b.graph);
  });

  it('do not plug into the wrong side of a lane’s own jack, or close a loop', () => {
    const b = new Builder();
    const l = lane(b);
    const j = addLaneJack(b.graph, l, 'in');
    if (!j.ok) throw new Error();
    b.graph = j.graph;
    const inside = b.node('drive', l);
    const outside = b.node('drive');
    const connected = (from: End, to: End) => connectAcross(b.graph, b.cat, b.ids, from, to);
    expect(connected({ id: inside, port: 'out' }, { id: l, port: 'in' })).toEqual({
      ok: false,
      reason: 'scope',
    });
    expect(connected({ id: l, port: 'in', inner: true }, { id: outside, port: 'in' })).toEqual({
      ok: false,
      reason: 'scope',
    });
    const there = connected({ id: inside, port: 'out' }, { id: outside, port: 'in' });
    if (!there.ok) throw new Error();
    b.graph = there.graph;
    expect(connected({ id: outside, port: 'out' }, { id: inside, port: 'in' })).toEqual({
      ok: false,
      reason: 'loop',
    });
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
  /** Moves a node, and drops the jacks no longer needed, as the editor does. */
  function move(b: Builder, node: string, target: string | null): void {
    const before = sound(b.graph, b.cat);
    const r = moveIntoLane(b.graph, b.cat, b.ids, [node], [], target);
    if (!r.ok) throw new Error(r.reason);
    b.graph = dropSpareJacks(r.graph);
    expect(b.graph.nodes[node]?.lane).toBe(target);
    expect(sound(b.graph, b.cat)).toEqual(before);
  }
  const jacks = (b: Builder, l: string) => b.graph.lanes[l]?.jacks.map((j) => j.label);
  /** The cables as they run, without their ids. */
  const layout = (b: Builder) =>
    Object.values(b.graph.cables)
      .map(({ from, to }) => JSON.stringify([from, to]))
      .sort();

  function grouped(b: Builder, ...nodes: string[]): string {
    const r = groupIntoLane(b.graph, b.cat, b.ids, nodes, [], 'Lane', RECT);
    if (!r.ok) throw new Error(r.reason);
    b.graph = r.graph;
    return r.lane;
  }

  it('keeps what moves connected, through jacks that go again with it', () => {
    const b = new Builder();
    const [, d1, amp, d2] = rig(b);
    const l = grouped(b, d1, amp, d2);
    const before = layout(b);
    // From the middle: there and back, like an effects loop.
    move(b, amp, null);
    expect(jacks(b, l)).toEqual(['In', 'Out', 'Out 2', 'In 2']);
    expect(Object.keys(b.graph.cables)).toHaveLength(8);
    move(b, amp, l);
    expect(jacks(b, l)).toEqual(['In', 'Out']);
    expect(layout(b)).toEqual(before);
  });

  it('takes the shortest way: from either end of a lane needs no new jack', () => {
    const b = new Builder();
    const [input, d1, amp, d2, output] = rig(b);
    const l = grouped(b, d1, amp, d2);
    const before = layout(b);
    for (const node of [d1, d2]) {
      move(b, node, null);
      expect(jacks(b, l)).toEqual(['In', 'Out']);
      expect(Object.keys(b.graph.cables)).toHaveLength(6);
      move(b, node, l);
      expect(layout(b)).toEqual(before);
    }
    // Nor does going in from outside.
    for (const node of [input, output]) {
      move(b, node, l);
      expect(Object.keys(b.graph.cables)).toHaveLength(5);
      move(b, node, null);
      expect(layout(b)).toEqual(before);
    }
  });

  it('into a lane that only passes the signal on, goes into its cable', () => {
    const b = new Builder();
    const [input, drive, output] = [b.node('input'), b.node('drive'), b.node('output')];
    const l = lane(b);
    for (const dir of ['in', 'out'] as const) {
      const r = addLaneJack(b.graph, l, dir);
      if (!r.ok) throw new Error();
      b.graph = r.graph;
    }
    b.chain(input, drive);
    b.wire(drive, { id: l, port: 'in' });
    b.wire({ id: l, port: 'in', inner: true }, { id: l, port: 'out', inner: true });
    b.wire({ id: l, port: 'out' }, output);
    move(b, drive, l);
    expect(jacks(b, l)).toEqual(['In', 'Out']);
    expect(Object.keys(b.graph.cables)).toHaveLength(4);
  });

  it('leaves a lane it does not enter or leave where it is in the signal', () => {
    const b = new Builder();
    const [, d1, amp] = rig(b);
    const pass = grouped(b, amp);
    move(b, amp, null);
    move(b, amp, pass);
    const other = lane(b);
    const through = (l: string) =>
      Object.values(b.graph.cables).filter((c) => c.from.id === l || c.to.id === l).length;
    const before = through(pass);
    move(b, d1, other);
    expect(through(pass)).toBe(before);
    expect(jacks(b, other)).toEqual(['In', 'Out']);
  });

  it('sounds the same wherever things go', () => {
    let seed = 7;
    const below = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const pick = <T>(list: readonly T[]): T => list[below(list.length)] as T;
    let cables = 0;
    for (let round = 0; round < 60; round++) {
      const b = new Builder();
      const a = lane(b);
      const inA = lane(b, a);
      const other = lane(b);
      const lanes = [null, a, inA, other];
      const nodes = ['input', 'output', 'drive', 'drive', 'amp-b', 'split', 'mix', 'mix'].map((t) =>
        b.node(t, pick(lanes)),
      );
      for (let i = 0; i < 40; i++) {
        const [from, to] = [pick(nodes), pick(nodes)];
        const ports = (id: string, dir: 'in' | 'out') =>
          nodePorts(b.graph, b.cat, b.graph.nodes[id] ?? raise()).filter((p) => p.dir === dir);
        const [out, into] = [ports(from, 'out'), ports(to, 'in')];
        if (out.length === 0 || into.length === 0) continue;
        const r = connectAcross(
          b.graph,
          b.cat,
          b.ids,
          { id: from, port: pick(out).id },
          { id: to, port: pick(into).id },
        );
        if (r.ok) b.graph = r.graph;
      }
      cables += resolveCables(b.graph, b.cat).length;
      for (let i = 0; i < 30; i++) {
        const before = sound(b.graph, b.cat);
        const some = [...new Set([pick(nodes), pick(nodes)])];
        const what = below(4) === 0 ? [[], [inA]] : [some, []];
        const r = moveIntoLane(b.graph, b.cat, b.ids, what[0] ?? [], what[1] ?? [], pick(lanes));
        if (!r.ok) continue;
        b.graph = dropSpareJacks(r.graph);
        expect(sound(b.graph, b.cat)).toEqual(before);
        // It is a valid graph, and no jack leads nowhere.
        expect(graphFromDocument(graphToDocument(b.graph), b.cat)).toEqual(b.graph);
        for (const l of Object.values(b.graph.lanes)) {
          for (const j of l.jacks) {
            expect(cableAt(b.graph, { id: l.id, port: j.id })).toBeDefined();
            expect(cableAt(b.graph, { id: l.id, port: j.id, inner: true })).toBeDefined();
          }
        }
      }
    }
    expect(cables).toBeGreaterThan(200);
  });

  it('refuses to put a lane inside itself', () => {
    const b = new Builder();
    const outer = lane(b);
    const inner = lane(b, outer);
    expect(moveIntoLane(b.graph, b.cat, b.ids, [], [outer], inner)).toEqual({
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
