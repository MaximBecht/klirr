import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import { History } from './history';
import { moveItems, setParam } from './ops';
import { emptyGraph } from './types';

describe('undo history', () => {
  it('undoes and redoes', () => {
    const b = new Builder();
    const h = new History(b.graph);
    const d = b.node('drive');
    h.push(b.graph);
    expect(h.undo()).toEqual(emptyGraph());
    expect(h.canUndo).toBe(false);
    expect(h.redo()?.nodes[d]).toBeDefined();
    expect(h.redo()).toBeNull();
  });

  it('makes one step of a drag or a knob turn', () => {
    const b = new Builder();
    const d = b.node('drive');
    const h = new History(b.graph);
    let g = b.graph;
    for (let k = 1; k <= 10; k++) {
      g = moveItems(g, [d], [], 16, 0);
      h.push(g, `move:${d}`);
    }
    h.seal();
    for (const v of [0.6, 0.7, 0.8]) {
      g = setParam(g, b.cat, d, 'gain', v);
      h.push(g, `param:${d}:gain`);
    }
    expect(h.undo()?.nodes[d]?.params.gain).toBe(0.5);
    expect(h.undo()).toBe(b.graph);
    expect(h.canUndo).toBe(false);
  });

  it('starts a new step after seal, even with the same key', () => {
    const b = new Builder();
    const d = b.node('drive');
    const h = new History(b.graph);
    const g1 = moveItems(b.graph, [d], [], 16, 0);
    h.push(g1, 'move');
    h.seal();
    h.push(moveItems(g1, [d], [], 16, 0), 'move');
    expect(h.undo()).toBe(g1);
  });

  it('forgets the redo branch on a new change, and keeps at most `limit` steps', () => {
    const b = new Builder();
    const d = b.node('drive');
    const h = new History(b.graph, 3);
    let g = b.graph;
    for (let k = 0; k < 5; k++) {
      g = moveItems(g, [d], [], 16, 0);
      h.push(g);
    }
    let undone = 0;
    while (h.undo()) undone++;
    expect(undone).toBe(3);
    h.redo();
    h.push(emptyGraph());
    expect(h.canRedo).toBe(false);
  });

  it('ignores a change that changes nothing', () => {
    const h = new History(emptyGraph());
    h.push(h.current);
    expect(h.canUndo).toBe(false);
  });

  it('knows what the present was made from, and not what was undone', () => {
    const b = new Builder();
    const first = b.graph;
    const h = new History(first);
    b.node('drive');
    const second = b.graph;
    h.push(second);
    expect([first, second].map((g) => h.isPartOf(g))).toEqual([true, true]);
    h.undo();
    expect([first, second].map((g) => h.isPartOf(g))).toEqual([true, false]);
  });
});
