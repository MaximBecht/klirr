import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import { cableAt } from './model';
import {
  addNode,
  checkCable,
  connect,
  disconnect,
  moveItems,
  removeItems,
  setConfig,
  setParam,
  switchType,
} from './ops';
import { MAX_NODES } from './types';

describe('adding nodes', () => {
  it('gives every knob and setting its default', () => {
    const b = new Builder();
    const id = b.node('amp-a');
    expect(b.graph.nodes[id]).toMatchObject({
      type: 'amp-a',
      lane: null,
      params: { gain: 0.5, bass: 0, master: 0.5 },
      bypass: false,
    });
  });

  it('refuses unknown types and more than the limit', () => {
    const b = new Builder();
    expect(addNode(b.graph, b.cat, b.ids, { type: 'nope', at: { x: 0, y: 0 } })).toEqual({
      ok: false,
      reason: 'unknown',
    });
    for (let i = 0; i < MAX_NODES; i++) b.node('drive');
    expect(addNode(b.graph, b.cat, b.ids, { type: 'drive', at: { x: 0, y: 0 } })).toEqual({
      ok: false,
      reason: 'limit',
    });
  });
});

describe('cables', () => {
  it('connects an output to an input, in either order', () => {
    const b = new Builder();
    const [a, d] = [b.node('input'), b.node('drive')];
    const r = connect(b.graph, b.cat, b.ids, { id: d, port: 'in' }, { id: a, port: 'out' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.cables[r.cable]).toMatchObject({
      from: { id: a, port: 'out' },
      to: { id: d, port: 'in' },
    });
  });

  it('refuses two outputs, unknown jacks and loops', () => {
    const b = new Builder();
    const [x, y, z] = [b.node('drive'), b.node('drive'), b.node('drive')];
    const check = (from: string, fp: string, to: string, tp: string) => {
      const r = checkCable(b.graph, b.cat, { id: from, port: fp }, { id: to, port: tp });
      return r.ok ? 'ok' : r.reason;
    };
    expect(check(x, 'out', y, 'out')).toBe('same-direction');
    expect(check(x, 'out', y, 'nope')).toBe('unknown-jack');
    expect(check(x, 'out', x, 'in')).toBe('loop');
    b.chain(x, y, z);
    expect(check(z, 'out', x, 'in')).toBe('loop');
  });

  it('takes one cable per jack, or replaces it when asked', () => {
    const b = new Builder();
    const [a, d1, d2] = [b.node('input'), b.node('drive'), b.node('drive')];
    const first = b.wire(a, d1);
    const again = connect(b.graph, b.cat, b.ids, { id: a, port: 'out' }, { id: d2, port: 'in' });
    expect(again).toEqual({ ok: false, reason: 'taken' });
    const swapped = connect(
      b.graph,
      b.cat,
      b.ids,
      { id: a, port: 'out' },
      { id: d2, port: 'in' },
      { replace: true },
    );
    expect(swapped.ok).toBe(true);
    if (!swapped.ok) return;
    expect(swapped.replaced.map((c) => c.id)).toEqual([first]);
    expect(Object.keys(swapped.graph.cables)).toHaveLength(1);
    expect(cableAt(swapped.graph, { id: d1, port: 'in' })).toBeUndefined();
  });

  it('allows mono into stereo and back', () => {
    const b = new Builder();
    const a = b.node('input', null, { stereo: true });
    const d = b.node('drive');
    const o = b.node('output');
    b.chain(a, d, o);
    expect(Object.keys(b.graph.cables)).toHaveLength(2);
  });

  it('refuses jacks of different kinds', () => {
    const b = new Builder();
    b.cat.register({
      key: 'expression',
      label: 'Expression',
      category: 'utility',
      ports: () => [{ id: 'out', dir: 'out', kind: 'control', channels: 1, label: 'out' }],
      params: [],
      defaultConfig: {},
    });
    const e = b.node('expression');
    const d = b.node('drive');
    const r = checkCable(b.graph, b.cat, { id: e, port: 'out' }, { id: d, port: 'in' });
    expect(r).toEqual({ ok: false, reason: 'kind' });
  });

  it('disconnects', () => {
    const b = new Builder();
    const c = b.wire(b.node('input'), b.node('output'));
    expect(disconnect(b.graph, c).cables).toEqual({});
    expect(disconnect(b.graph, 'nope')).toBe(b.graph);
  });
});

describe('switching models', () => {
  it('keeps cables on jacks the new model also has', () => {
    const b = new Builder();
    const [i, amp, o] = [b.node('input'), b.node('amp-a'), b.node('output')];
    b.chain(i, amp, o);
    const r = switchType(b.graph, b.cat, amp, 'amp-b');
    expect(r.detached).toEqual([]);
    expect(Object.keys(r.graph.cables)).toHaveLength(2);
    expect(r.graph.nodes[amp]?.type).toBe('amp-b');
  });

  it('pulls out cables on jacks the new model lacks, and never plugs any in', () => {
    const b = new Builder();
    const [amp, d1, d2] = [b.node('amp-b'), b.node('drive'), b.node('drive')];
    const send = b.wire({ id: amp, port: 'send' }, d1);
    const ret = b.wire(d1, { id: amp, port: 'return' });
    b.wire(amp, d2);
    const toA = switchType(b.graph, b.cat, amp, 'amp-a');
    expect(toA.detached.map((c) => c.id).sort()).toEqual([send, ret].sort());
    expect(Object.keys(toA.graph.cables)).toHaveLength(1);
    // Back to B: the loop jacks are there again but stay empty.
    const back = switchType(toA.graph, b.cat, amp, 'amp-b');
    expect(back.detached).toEqual([]);
    expect(Object.keys(back.graph.cables)).toHaveLength(1);
  });

  it('pulls out a cable whose jack id differs (out → out_l)', () => {
    const b = new Builder();
    const [d, o] = [b.node('drive'), b.node('output')];
    b.wire(d, o);
    const r = switchType(b.graph, b.cat, d, 'stereo-delay');
    expect(r.detached).toHaveLength(1);
    expect(r.graph.cables).toEqual({});
  });

  it('keeps knob values by name, within the new range', () => {
    const b = new Builder();
    const amp = b.node('amp-a');
    b.graph = setParam(b.graph, b.cat, amp, 'gain', 0.9);
    const r = switchType(b.graph, b.cat, amp, 'amp-b');
    // amp-b's gain runs 0..10: 0.9 stays 0.9; presence is new and takes its default.
    expect(r.graph.nodes[amp]?.params).toEqual({ gain: 0.9, presence: 0.5 });
  });
});

describe('settings and knobs', () => {
  it('pulls out cables when a config change removes jacks', () => {
    const b = new Builder();
    const mix = b.node('mix', null, { inputs: 3 });
    const [x, y, z] = [b.node('drive'), b.node('drive'), b.node('drive')];
    b.wire(x, mix);
    b.wire(y, { id: mix, port: 'in2' });
    const third = b.wire(z, { id: mix, port: 'in3' });
    const r = setConfig(b.graph, b.cat, mix, 'inputs', 2);
    expect(r.detached.map((c) => c.id)).toEqual([third]);
    expect(Object.keys(r.graph.cables)).toHaveLength(2);
  });

  it('ignores config keys the type does not have and values of the wrong type', () => {
    const b = new Builder();
    const mix = b.node('mix');
    expect(setConfig(b.graph, b.cat, mix, 'colour', 'red').graph).toBe(b.graph);
    expect(setConfig(b.graph, b.cat, mix, 'inputs', 'many').graph).toBe(b.graph);
  });

  it('clamps knob values', () => {
    const b = new Builder();
    const amp = b.node('amp-a');
    expect(setParam(b.graph, b.cat, amp, 'bass', 99).nodes[amp]?.params.bass).toBe(12);
    expect(setParam(b.graph, b.cat, amp, 'nope', 1)).toBe(b.graph);
  });
});

describe('moving and removing', () => {
  it('removes nodes with their cables', () => {
    const b = new Builder();
    const [i, d, o] = [b.node('input'), b.node('drive'), b.node('output')];
    b.chain(i, d, o);
    const g = removeItems(b.graph, [d], []);
    expect(Object.keys(g.nodes)).toEqual([i, o]);
    expect(g.cables).toEqual({});
  });

  it('moves nodes', () => {
    const b = new Builder();
    const d = b.node('drive');
    const before = b.graph.nodes[d];
    const g = moveItems(b.graph, [d], [], 16, -32);
    expect(g.nodes[d]).toMatchObject({ x: (before?.x ?? 0) + 16, y: (before?.y ?? 0) - 32 });
  });
});
