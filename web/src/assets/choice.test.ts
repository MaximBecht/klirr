import { describe, expect, it } from 'vitest';
import { choose, chooseAll, NOTHING, only } from './choice';

const KEYS = ['a', 'b', 'c', 'd', 'e'];

describe('choosing in a list', () => {
  it('one takes the place of another, and there is no going past the ends', () => {
    expect(choose(KEYS, only('b'), 2, 'one')).toEqual(only('c'));
    expect(choose(KEYS, only('b'), 9, 'one')).toEqual(only('e'));
    expect(choose(KEYS, NOTHING, -1, 'one')).toEqual(only('a'));
    expect(choose([], only('b'), 0, 'one')).toEqual(only('b'));
  });

  it('several, one by one', () => {
    let now = choose(KEYS, only('b'), 3, 'toggle');
    expect([...now.chosen]).toEqual(['b', 'd']);
    now = choose(KEYS, now, 1, 'toggle');
    expect([...now.chosen]).toEqual(['d']);
    expect(now.active).toBe('b');
  });

  it('a range grows and shrinks from where it started', () => {
    let now = choose(KEYS, only('c'), 4, 'range');
    expect([...now.chosen]).toEqual(['c', 'd', 'e']);
    now = choose(KEYS, now, 1, 'range');
    expect([...now.chosen]).toEqual(['b', 'c']);
    expect(now.active).toBe('b');
    // Where it started is not in the list any more.
    expect(choose(['a', 'b'], now, 0, 'range')).toEqual(only('a'));
    expect(choose(KEYS, NOTHING, 2, 'range')).toEqual(only('c'));
  });

  it('all of them', () => {
    const now = chooseAll(KEYS, only('c'));
    expect(now.chosen.size).toBe(5);
    expect(now.active).toBe('c');
    expect(chooseAll(['x', 'y'], only('c')).active).toBe('x');
    expect(chooseAll([], NOTHING).active).toBeNull();
  });
});
