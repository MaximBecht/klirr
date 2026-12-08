import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import { addLaneJack, createLane } from './lanes';
import { flatten, liveNodes } from './order';
import { moveItems, setBypass, switchType } from './ops';
import type { Graph } from './types';

function lane(b: Builder, parent: string | null = null): string {
  const r = createLane(b.graph, b.ids, {
    name: 'Lane',
    parent,
    rect: { x: 0, y: 0, w: 400, h: 200 },
  });
  if (!r.ok) throw new Error(r.reason);
  b.graph = r.graph;
  return r.lane;
}

function jack(b: Builder, laneId: string, dir: 'in' | 'out'): string {
  const r = addLaneJack(b.graph, laneId, dir);
  if (!r.ok) throw new Error(r.reason);
  b.graph = r.graph;
  return r.jack;
}

const ids = (g: Graph, b: Builder) => flatten(g, b.cat).nodes.map((n) => n.id);

describe('flatten', () => {
  it('lists a chain in signal order, whatever order it was built in', () => {
    const b = new Builder();
    const o = b.node('output');
    const amp = b.node('amp-a');
    const d = b.node('drive');
    const i = b.node('input');
    b.chain(i, d, amp, o);
    expect(ids(b.graph, b)).toEqual([i, d, amp, o]);
    expect(flatten(b.graph, b.cat).cables).toEqual([
      { from: { node: i, port: 'out' }, to: { node: d, port: 'in' } },
      { from: { node: d, port: 'out' }, to: { node: amp, port: 'in' } },
      { from: { node: amp, port: 'out' }, to: { node: o, port: 'in' } },
    ]);
  });

  it('leaves out nodes off every input → output path', () => {
    const b = new Builder();
    const [i, d, o] = [b.node('input'), b.node('drive'), b.node('output')];
    const dangling = b.node('drive');
    const deadEnd = b.node('drive');
    b.chain(i, d, o);
    b.wire(dangling, deadEnd);
    expect(ids(b.graph, b)).toEqual([i, d, o]);
    expect(liveNodes(b.graph, b.cat)).toEqual(new Set([i, d, o]));
  });

  it('keeps nodes that hold sound, and lets them play without an input', () => {
    const b = new Builder();
    const drive = b.cat.get('drive');
    if (!drive) throw new Error('no drive');
    b.cat.register({ ...drive, key: 'looper', holdsSound: true });
    const [loop, after, o] = [b.node('looper'), b.node('drive'), b.node('output')];
    expect(ids(b.graph, b)).toEqual([loop]);
    expect(liveNodes(b.graph, b.cat)).toEqual(new Set());
    b.chain(loop, after, o);
    expect(ids(b.graph, b)).toEqual([loop, after, o]);
    expect(liveNodes(b.graph, b.cat)).toEqual(new Set([loop, after, o]));
  });

  it('orders parallel paths by position, deterministically', () => {
    const b = new Builder();
    const [i, s, top, bottom, m, o] = [
      b.node('input'),
      b.node('split'),
      b.node('drive'),
      b.node('drive'),
      b.node('mix'),
      b.node('output'),
    ];
    b.chain(i, s);
    b.wire({ id: s, port: 'out_a' }, top);
    b.wire({ id: s, port: 'out_b' }, bottom);
    b.wire(top, m);
    b.wire(bottom, { id: m, port: 'in2' });
    b.wire(m, o);
    // Put `bottom` further left: it goes first among the two free nodes.
    const g = moveItems(b.graph, [bottom], [], -1000, 0);
    const order = ids(g, b);
    expect(order).toEqual([i, s, bottom, top, m, o]);
  });

  it('carries type, bypass, config and knob values', () => {
    const b = new Builder();
    const [i, d, o] = [b.node('input'), b.node('drive'), b.node('output')];
    b.chain(i, d, o);
    const g = setBypass(b.graph, d, true);
    expect(flatten(g, b.cat).nodes[1]).toEqual({
      id: d,
      type: 'drive',
      bypass: true,
      config: {},
      params: { gain: 0.5, tone: 0.5, level: 0.5 },
    });
  });

  it('follows signals through lane jacks, also nested and jack to jack', () => {
    const b = new Builder();
    const i = b.node('input');
    const o = b.node('output');
    const outer = lane(b);
    const inner = lane(b, outer);
    const d = b.node('drive', inner);
    const [oi, oo] = [jack(b, outer, 'in'), jack(b, outer, 'out')];
    const [ii, io] = [jack(b, inner, 'in'), jack(b, inner, 'out')];
    b.wire(i, { id: outer, port: oi });
    b.wire({ id: outer, port: oi, inner: true }, { id: inner, port: ii });
    b.wire({ id: inner, port: ii, inner: true }, d);
    b.wire(d, { id: inner, port: io, inner: true });
    b.wire({ id: inner, port: io }, { id: outer, port: oo, inner: true });
    b.wire({ id: outer, port: oo }, o);
    const flat = flatten(b.graph, b.cat);
    expect(flat.nodes.map((n) => n.id)).toEqual([i, d, o]);
    expect(flat.cables).toEqual([
      { from: { node: i, port: 'out' }, to: { node: d, port: 'in' } },
      { from: { node: d, port: 'out' }, to: { node: o, port: 'in' } },
    ]);
  });

  it('passes a lane straight through when its in jack is wired to its out jack inside', () => {
    const b = new Builder();
    const i = b.node('input');
    const o = b.node('output');
    const l = lane(b);
    const [ji, jo] = [jack(b, l, 'in'), jack(b, l, 'out')];
    b.wire(i, { id: l, port: ji });
    b.wire({ id: l, port: ji, inner: true }, { id: l, port: jo, inner: true });
    b.wire({ id: l, port: jo }, o);
    expect(flatten(b.graph, b.cat).cables).toEqual([
      { from: { node: i, port: 'out' }, to: { node: o, port: 'in' } },
    ]);
  });

  it('cuts the chain at a node whose type is missing', () => {
    const b = new Builder();
    const [i, d, o] = [b.node('input'), b.node('drive'), b.node('output')];
    b.chain(i, d, o);
    b.cat.unregister('drive');
    expect(flatten(b.graph, b.cat)).toEqual({ nodes: [], cables: [] });
  });

  it('keeps an amp with a pedal in its effects loop', () => {
    const b = new Builder();
    const [i, amp, fx, o] = [b.node('input'), b.node('amp-b'), b.node('drive'), b.node('output')];
    b.chain(i, amp, o);
    b.wire({ id: amp, port: 'send' }, fx);
    b.wire(fx, { id: amp, port: 'return' });
    expect(new Set(ids(b.graph, b))).toEqual(new Set([i, amp, fx, o]));
    // Switching to an amp without a loop pulls the loop cables, and the pedal drops out.
    const g = switchType(b.graph, b.cat, amp, 'amp-a').graph;
    expect(ids(g, b)).toEqual([i, amp, o]);
  });
});
