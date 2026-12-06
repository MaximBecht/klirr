import { describe, expect, it } from 'vitest';
import {
  copyItems,
  isEmptySnippet,
  pasteSnippet,
  snippetFromText,
  snippetToText,
  type Snippet,
} from './clipboard';
import { Builder } from './fixtures.test-util';
import { createLane, groupIntoLane } from './lanes';
import { flatten } from './order';
import { emptyGraph, MAX_LANE_DEPTH, MAX_NODES } from './types';

const RECT = { x: 0, y: 0, w: 400, h: 200 };

describe('copy', () => {
  it('takes the cables between copied nodes, not those to the rest', () => {
    const b = new Builder();
    const [i, d1, d2, o] = [b.node('input'), b.node('drive'), b.node('drive'), b.node('output')];
    b.chain(i, d1, d2, o);
    const s = copyItems(b.graph, [d1, d2], []);
    expect(Object.keys(s.graph.nodes).sort()).toEqual([d1, d2].sort());
    expect(Object.values(s.graph.cables).map((c) => [c.from.id, c.to.id])).toEqual([[d1, d2]]);
  });

  it('puts the copied items at (0, 0)', () => {
    const b = new Builder();
    const [d1, d2] = [b.node('drive'), b.node('drive')];
    const s = copyItems(b.graph, [d1, d2], []);
    const xs = Object.values(s.graph.nodes).map((n) => n.x);
    expect(Math.min(...xs)).toBe(0);
  });

  it('takes a lane with everything inside and its inner cables', () => {
    const b = new Builder();
    const [i, d1, amp, o] = [b.node('input'), b.node('drive'), b.node('amp-a'), b.node('output')];
    b.chain(i, d1, amp, o);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d1, amp], [], 'Front', RECT);
    if (!r.ok) throw new Error();
    const s = copyItems(r.graph, [], [r.lane]);
    expect(Object.keys(s.graph.lanes)).toEqual([r.lane]);
    expect(s.graph.lanes[r.lane]?.parent).toBeNull();
    expect(Object.keys(s.graph.nodes).sort()).toEqual([d1, amp].sort());
    // Jack → drive, drive → amp, amp → jack; the cables outside the lane stay behind.
    expect(Object.keys(s.graph.cables)).toHaveLength(3);
  });

  it('copies a node out of a lane without the cable to the lane jack', () => {
    const b = new Builder();
    const [i, d1, o] = [b.node('input'), b.node('drive'), b.node('output')];
    b.chain(i, d1, o);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d1], [], 'L', RECT);
    if (!r.ok) throw new Error();
    const s = copyItems(r.graph, [d1], []);
    expect(s.graph.nodes[d1]?.lane).toBeNull();
    expect(s.graph.cables).toEqual({});
  });
});

describe('paste', () => {
  it('pastes with fresh ids, at the given point, plugged into nothing outside', () => {
    const b = new Builder();
    const [i, d1, d2, o] = [b.node('input'), b.node('drive'), b.node('drive'), b.node('output')];
    b.chain(i, d1, d2, o);
    const s = copyItems(b.graph, [d1, d2], []);
    const r = pasteSnippet(b.graph, b.cat, b.ids, s, { lane: null, at: { x: 1000, y: 500 } });
    if (!r.ok) throw new Error(r.reason);
    expect(r.nodes).toHaveLength(2);
    for (const id of r.nodes) expect([i, d1, d2, o]).not.toContain(id);
    expect(Math.min(...r.nodes.map((id) => r.graph.nodes[id]?.x ?? 0))).toBe(1000);
    expect(Object.keys(r.graph.cables)).toHaveLength(4);
    // The original chain still plays the same.
    expect(flatten(r.graph, b.cat)).toEqual(flatten(b.graph, b.cat));
  });

  it('pastes a lane into another lane, and into another graph', () => {
    const b = new Builder();
    const [i, d1, amp, o] = [b.node('input'), b.node('drive'), b.node('amp-a'), b.node('output')];
    b.chain(i, d1, amp, o);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d1, amp], [], 'Front', RECT);
    if (!r.ok) throw new Error();
    const s = copyItems(r.graph, [], [r.lane]);

    const target = createLane(r.graph, b.ids, { name: 'Box', rect: RECT });
    if (!target.ok) throw new Error();
    const p = pasteSnippet(target.graph, b.cat, b.ids, s, {
      lane: target.lane,
      at: { x: 0, y: 0 },
    });
    if (!p.ok) throw new Error(p.reason);
    const [pasted] = p.lanes;
    expect(pasted && p.graph.lanes[pasted]?.parent).toBe(target.lane);
    expect(pasted && p.graph.lanes[pasted]?.jacks).toHaveLength(2);

    const other = pasteSnippet(emptyGraph(), b.cat, b.ids, s, { lane: null, at: { x: 0, y: 0 } });
    if (!other.ok) throw new Error(other.reason);
    expect(Object.keys(other.graph.nodes)).toHaveLength(2);
    expect(Object.keys(other.graph.cables)).toHaveLength(3);
  });

  it('refuses to go past the node limit or the lane depth', () => {
    const b = new Builder();
    for (let k = 0; k < MAX_NODES - 1; k++) b.node('drive');
    const two = copyItems(b.graph, Object.keys(b.graph.nodes).slice(0, 2), []);
    const at = { x: 0, y: 0 };
    expect(pasteSnippet(b.graph, b.cat, b.ids, two, { lane: null, at })).toEqual({
      ok: false,
      reason: 'limit',
    });

    const c = new Builder();
    let parent: string | null = null;
    for (let d = 0; d < MAX_LANE_DEPTH; d++) {
      const r = createLane(c.graph, c.ids, { name: 'L', parent, rect: RECT });
      if (!r.ok) throw new Error();
      c.graph = r.graph;
      parent = r.lane;
    }
    const deepest = parent;
    const top = Object.values(c.graph.lanes).find((l) => l.parent === null);
    const tower = copyItems(c.graph, [], top ? [top.id] : []);
    expect(pasteSnippet(c.graph, c.cat, c.ids, tower, { lane: deepest, at })).toEqual({
      ok: false,
      reason: 'limit',
    });
  });
});

describe('clipboard text', () => {
  it('round-trips', () => {
    const b = new Builder();
    const [d1, d2] = [b.node('drive'), b.node('amp-b')];
    b.wire(d1, d2);
    const s = copyItems(b.graph, [d1, d2], []);
    const back = snippetFromText(snippetToText(s), b.cat);
    expect(back?.graph).toEqual(s.graph);
  });

  it('ignores text that is not a snippet', () => {
    const b = new Builder();
    for (const text of [
      '',
      'hello',
      '{',
      '{"format":"other"}',
      '[1,2]',
      '{"format":"klirr.rig-snippet","version":99}',
    ]) {
      expect(snippetFromText(text, b.cat)).toBeNull();
    }
  });

  it('repairs a hostile snippet instead of trusting it', () => {
    const b = new Builder();
    const text = JSON.stringify({
      format: 'klirr.rig-snippet',
      version: 1,
      nodes: [
        { id: 'a', type: 'drive', x: 0, y: 0, params: { gain: 99, bogus: 1 } },
        { id: 'a', type: 'drive', x: 0, y: 0 },
        { id: 'b', type: 'drive', x: 'far', y: null, lane: 'nowhere' },
        { type: 'drive' },
        null,
      ],
      cables: [
        { id: 'c1', from: { id: 'a', port: 'out' }, to: { id: 'b', port: 'in' } },
        { id: 'c2', from: { id: 'b', port: 'out' }, to: { id: 'a', port: 'in' } },
        { id: 'c3', from: { id: 'a', port: 'out' }, to: { id: 'zz', port: 'in' } },
      ],
    });
    const s = snippetFromText(text, b.cat) as Snippet;
    expect(Object.keys(s.graph.nodes)).toEqual(['a', 'b']);
    expect(s.graph.nodes.a?.params).toEqual({ gain: 1, tone: 0.5, level: 0.5 });
    expect(s.graph.nodes.b).toMatchObject({ x: 0, y: 0, lane: null });
    // c2 would close a loop, c3 goes nowhere.
    expect(Object.keys(s.graph.cables)).toEqual(['c1']);
    expect(isEmptySnippet(s)).toBe(false);
  });
});
