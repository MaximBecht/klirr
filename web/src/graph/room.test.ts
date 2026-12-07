import { describe, expect, it } from 'vitest';
import { Builder } from './fixtures.test-util';
import { intersects, itemRect, LANE_SIDE } from './geometry';
import { addLaneJack } from './lanes';
import { moveItems } from './ops';
import { groupWithRoom, openLane, settleLanes } from './room';
import type { Rect } from './types';

/** A row of five nodes with the middle three in a lane, and a row below it. */
function rows() {
  const b = new Builder();
  const row = [
    b.node('input'),
    b.node('drive'),
    b.node('amp-a'),
    b.node('drive'),
    b.node('output'),
  ] as const;
  b.chain(...row);
  const below = b.node('drive');
  b.graph = moveItems(b.graph, [below], [], -1000, 400);
  row.forEach((id, i) => (b.graph = moveItems(b.graph, [id], [], i * 120, 0)));
  const inside = row.slice(1, 4);
  const r = groupWithRoom(b.graph, b.cat, b.ids, inside, [], 'L');
  if (!r.ok) throw new Error(r.reason);
  b.graph = r.graph;
  const at = (id: string): Rect => {
    const x = itemRect(b.graph, b.cat, id);
    if (!x) throw new Error(id);
    return x;
  };
  return { b, row, below, lane: r.lane, at };
}

describe('room for lanes', () => {
  it('moves the neighbours of a new lane aside', () => {
    const { row, lane, at } = rows();
    for (const id of [row[0], row[4]]) expect(intersects(at(id), at(lane))).toBe(false);
    for (const id of row.slice(1, 4)) expect(intersects(at(id), at(lane))).toBe(true);
  });

  it('closes up when a lane closes; opening it again brings everything back', () => {
    const { b, row, below, lane, at } = rows();
    const before = b.graph;
    const gap = at(row[4]).x - (at(lane).x + at(lane).w);
    b.graph = openLane(b.graph, b.cat, lane, false);
    expect(at(row[4]).x - (at(lane).x + at(lane).w)).toBe(gap);
    expect(at(below).y).toBeLessThan(before.nodes[below]?.y ?? 0);
    b.graph = openLane(b.graph, b.cat, lane, true);
    expect(b.graph).toEqual(before);
    expect(openLane(b.graph, b.cat, lane, true)).toBe(b.graph);
  });

  it('keeps the row below clear of what stands next to a closed lane', () => {
    const { b, row, below, lane, at } = rows();
    const apart = at(below).y - Math.max(...[...row, lane].map((id) => at(id).y + at(id).h));
    b.graph = openLane(b.graph, b.cat, lane, false);
    const shown = [row[0], row[4], lane];
    const foot = Math.max(...shown.map((id) => at(id).y + at(id).h));
    expect(at(below).y - foot).toBe(apart);
  });

  it('leaves things where they are if they would close up onto each other', () => {
    const { b, row, lane, at } = rows();
    // Level with the lane's foot, right of where the output would land.
    const far = b.node('drive');
    const l = at(lane);
    const n = b.graph.nodes[far];
    if (!n) throw new Error();
    b.graph = moveItems(b.graph, [far], [], l.x + 208 - n.x, l.y - 80 - n.y);
    const tall = row[4];
    b.graph = moveItems(b.graph, [tall], [], 0, l.y - 48 - at(tall).y);
    const closed = openLane(b.graph, b.cat, lane, false);
    expect(closed.nodes[tall]).toEqual(b.graph.nodes[tall]);
  });

  it('lets a lane grow with its contents, and the lanes around it too', () => {
    const { b, row, lane, at } = rows();
    const outer = groupWithRoom(b.graph, b.cat, b.ids, [], [lane], 'O');
    if (!outer.ok) throw new Error();
    b.graph = outer.graph;
    expect(settleLanes(b.graph, b.cat)).toBe(b.graph);
    b.graph = settleLanes(moveItems(b.graph, [row[3]], [], 320, 0), b.cat);
    const right = (r: Rect) => r.x + r.w;
    expect(right(at(lane)) - right(at(row[3]))).toBeGreaterThanOrEqual(LANE_SIDE);
    expect(right(at(outer.lane)) - right(at(lane))).toBeGreaterThanOrEqual(LANE_SIDE);
    expect(intersects(at(outer.lane), at(row[4]))).toBe(false);
  });

  it('gives a lane height for its jacks', () => {
    const { b, lane, at } = rows();
    for (let i = 0; i < 12; i++) {
      const r = addLaneJack(b.graph, lane, 'in');
      if (r.ok) b.graph = r.graph;
    }
    b.graph = settleLanes(b.graph, b.cat);
    expect(at(lane).h).toBeGreaterThanOrEqual(13 * 32);
  });
});
