import { describe, expect, it } from 'vitest';
import { graphFromDocument, graphToDocument } from './document';
import { Builder } from './fixtures.test-util';
import { groupIntoLane } from './lanes';
import { flatten } from './order';

describe('stored graphs', () => {
  it('round-trip through JSON', () => {
    const b = new Builder();
    const [i, d, amp, o] = [b.node('input'), b.node('drive'), b.node('amp-b'), b.node('output')];
    b.chain(i, d, amp, o);
    const r = groupIntoLane(b.graph, b.cat, b.ids, [d, amp], [], 'Front', {
      x: 0,
      y: 0,
      w: 400,
      h: 200,
    });
    if (!r.ok) throw new Error();
    const json = JSON.parse(JSON.stringify(graphToDocument(r.graph))) as unknown;
    expect(graphFromDocument(json, b.cat)).toEqual(r.graph);
  });

  it('keep nodes of unknown types, with their cables', () => {
    const b = new Builder();
    const [i, d, o] = [b.node('input'), b.node('drive'), b.node('output')];
    b.chain(i, d, o);
    const json = JSON.parse(JSON.stringify(graphToDocument(b.graph))) as unknown;
    b.cat.unregister('drive');
    const g = graphFromDocument(json, b.cat);
    expect(g.nodes[d]?.type).toBe('drive');
    expect(Object.keys(g.cables)).toHaveLength(2);
    expect(flatten(g, b.cat).nodes).toEqual([]);
    // Once the type is back, the chain plays again.
    const b2 = new Builder();
    expect(flatten(g, b2.cat).nodes.map((n) => n.id)).toEqual([i, d, o]);
  });

  it('repair what does not fit', () => {
    const b = new Builder();
    const g = graphFromDocument(
      {
        nodes: [
          { id: 'i', type: 'input', x: 0, y: 0 },
          { id: 'd', type: 'drive', x: 0, y: 0, lane: 'L1' },
          { id: 'o', type: 'output', x: 0, y: 0, lane: 'gone' },
        ],
        lanes: [
          {
            id: 'L1',
            parent: 'L2',
            jacks: [
              { id: 'in', dir: 'in' },
              { id: 'in', dir: 'out' },
            ],
          },
          { id: 'L2', parent: 'L1' },
        ],
        cables: [
          // Stored backwards: turned round.
          { id: 'c1', from: { id: 'L1', port: 'in' }, to: { id: 'i', port: 'out' } },
          { id: 'c2', from: { id: 'L1', port: 'in', inner: true }, to: { id: 'd', port: 'in' } },
          // A second cable on the same jack.
          { id: 'c3', from: { id: 'L1', port: 'in', inner: true }, to: { id: 'd', port: 'in' } },
          // Across a lane edge without a jack.
          { id: 'c4', from: { id: 'd', port: 'out' }, to: { id: 'o', port: 'in' } },
        ],
      },
      b.cat,
    );
    expect(g.nodes.o?.lane).toBeNull();
    // The lane loop is broken; one of the two lanes is at the top.
    expect(Object.values(g.lanes).some((l) => l.parent === null)).toBe(true);
    expect(g.lanes.L1?.jacks).toHaveLength(1);
    expect(Object.keys(g.cables)).toEqual(['c1', 'c2']);
    expect(g.cables.c1?.from).toEqual({ id: 'i', port: 'out' });
  });

  it('read garbage as an empty graph', () => {
    const b = new Builder();
    for (const raw of [null, 42, 'x', [], { nodes: 'no' }]) {
      expect(graphFromDocument(raw, b.cat)).toEqual({ nodes: {}, lanes: {}, cables: {} });
    }
  });
});
