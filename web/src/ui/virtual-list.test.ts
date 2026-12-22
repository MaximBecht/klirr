import { describe, expect, it } from 'vitest';
import { rowsInView } from './virtual-list';

describe('the rows of a long list that are drawn', () => {
  it('are the ones in view and a few more', () => {
    expect(rowsInView({ top: 0, height: 400 }, 40, 5000, 5)).toEqual([0, 15]);
    expect(rowsInView({ top: 4010, height: 400 }, 40, 5000, 5)).toEqual([95, 116]);
    expect(rowsInView({ top: 200_000 - 400, height: 400 }, 40, 5000, 5)).toEqual([4985, 5000]);
  });

  it('are never more than there are', () => {
    expect(rowsInView({ top: 0, height: 400 }, 40, 3, 5)).toEqual([0, 3]);
    expect(rowsInView({ top: 0, height: 400 }, 40, 0, 5)).toEqual([0, 0]);
    // Scrolled further than a list that has just got shorter.
    expect(rowsInView({ top: 9000, height: 400 }, 40, 3, 5)).toEqual([3, 3]);
  });

  it('are a few while nobody knows how high one is', () => {
    expect(rowsInView({ top: 0, height: 0 }, 0, 5000, 5)).toEqual([0, 5]);
  });
});
