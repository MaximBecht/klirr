// A small catalogue and graph builders for the graph core's tests.

import { Catalogue, type NodeTypeDef } from './catalogue';
import { addNode, connect } from './ops';
import { counterIds, emptyGraph, type End, type Graph, type IdGen, type PortSpec } from './types';

const port = (id: string, dir: 'in' | 'out', channels: 1 | 2 = 1): PortSpec => ({
  id,
  dir,
  kind: 'audio',
  channels,
  label: id,
});

const knob = (name: string, min = 0, max = 1, dflt = 0.5) => ({
  name,
  label: name,
  min,
  max,
  default: dflt,
  unit: '',
  stepped: false,
});

export const TYPES: NodeTypeDef[] = [
  {
    key: 'input',
    label: 'Input',
    category: 'input',
    ports: (c) => [port('out', 'out', c.stereo === true ? 2 : 1)],
    params: [knob('trim', -24, 24, 0)],
    defaultConfig: { stereo: false },
  },
  {
    key: 'output',
    label: 'Output',
    category: 'output',
    ports: (c) => [port('in', 'in', c.stereo === true ? 2 : 1)],
    params: [knob('level', -60, 12, 0)],
    defaultConfig: { stereo: true },
  },
  {
    key: 'amp-a',
    label: 'Amp A',
    category: 'amp',
    ports: () => [port('in', 'in'), port('out', 'out')],
    params: [knob('gain'), knob('bass', -12, 12, 0), knob('master')],
    defaultConfig: {},
  },
  {
    // Has an effects loop: send and return.
    key: 'amp-b',
    label: 'Amp B',
    category: 'amp',
    ports: () => [port('in', 'in'), port('return', 'in'), port('send', 'out'), port('out', 'out')],
    routes: [
      ['in', 'send'],
      ['in', 'out'],
      ['return', 'out'],
    ],
    params: [knob('gain', 0, 10, 5), knob('presence')],
    defaultConfig: {},
  },
  {
    key: 'drive',
    label: 'Drive',
    category: 'pedal',
    ports: () => [port('in', 'in'), port('out', 'out')],
    params: [knob('gain'), knob('tone'), knob('level')],
    defaultConfig: {},
  },
  {
    // A pedal whose output id differs: out_l instead of out.
    key: 'stereo-delay',
    label: 'Stereo Delay',
    category: 'pedal',
    ports: () => [port('in', 'in'), port('out_l', 'out'), port('out_r', 'out')],
    params: [knob('time', 1, 2000, 300)],
    defaultConfig: {},
  },
  {
    key: 'split',
    label: 'A/B-Y',
    category: 'utility',
    ports: () => [port('in', 'in'), port('out_a', 'out'), port('out_b', 'out')],
    params: [],
    defaultConfig: {},
  },
  {
    key: 'mix',
    label: 'Mix',
    category: 'utility',
    ports: (c) => {
      const n = typeof c.inputs === 'number' ? c.inputs : 2;
      return [
        ...Array.from({ length: n }, (_, i) => port(i === 0 ? 'in' : `in${i + 1}`, 'in')),
        port('out', 'out'),
      ];
    },
    params: [],
    defaultConfig: { inputs: 2 },
  },
];

export function testCatalogue(): Catalogue {
  return new Catalogue(TYPES);
}

/** Builds graphs tersely in tests: `b.node('drive')`, `b.wire(a, b)`. */
export class Builder {
  graph: Graph = emptyGraph();
  readonly cat = testCatalogue();
  readonly ids: IdGen = counterIds();
  private x = 0;

  node(type: string, lane: string | null = null, config = {}): string {
    const r = addNode(this.graph, this.cat, this.ids, {
      type,
      at: { x: (this.x += 200), y: 0 },
      lane,
      config,
    });
    if (!r.ok) throw new Error(`addNode ${type}: ${r.reason}`);
    this.graph = r.graph;
    return r.node;
  }

  /** Connects `a`'s output jack to `b`'s input jack (`out` / `in` by default). */
  wire(a: string | End, b: string | End): string {
    const from = typeof a === 'string' ? { id: a, port: 'out' } : a;
    const to = typeof b === 'string' ? { id: b, port: 'in' } : b;
    const r = connect(this.graph, this.cat, this.ids, from, to);
    if (!r.ok) throw new Error(`connect: ${r.reason}`);
    this.graph = r.graph;
    return r.cable;
  }

  chain(...ids: string[]): void {
    for (let i = 1; i < ids.length; i++) this.wire(ids[i - 1] ?? '', ids[i] ?? '');
  }
}
