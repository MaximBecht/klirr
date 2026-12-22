import { describe, expect, it } from 'vitest';
import {
  changeTags,
  cleanTag,
  cleanTags,
  countTags,
  hasTag,
  readTags,
  storedTags,
  type TagMap,
} from './tags';

describe('a tag', () => {
  it('is trimmed, with single spaces, and not too long', () => {
    expect(cleanTag('  high \t gain ')).toBe('high gain');
    expect(cleanTag('x'.repeat(30))).toBe('x'.repeat(24));
    expect(cleanTag(`${'x'.repeat(23)} yz`)).toBe('x'.repeat(23));
    // Not cut through the middle of a sign.
    expect(cleanTag('🎸'.repeat(30))).toBe('🎸'.repeat(24));
    expect(cleanTag(' \n ')).toBe('');
  });

  it('is there once, however it is written, in order', () => {
    expect(cleanTags(['rock', 'Metal', ' metal', 'Take 10', 'take 2', '', 5])).toEqual([
      'Metal',
      'rock',
      'take 2',
      'Take 10',
    ]);
    for (const raw of [undefined, null, 'rock', { 0: 'rock' }]) expect(cleanTags(raw)).toEqual([]);
  });
});

describe('the stored tags', () => {
  it('are read, whatever is there', () => {
    const tags = readTags({ 'nam:a': ['b', 'A'], 'ir:1': [], 'ir:2': 'x' });
    expect([...tags]).toEqual([['nam:a', ['A', 'b']]]);
    expect(readTags(storedTags(tags))).toEqual(tags);
    for (const raw of [undefined, null, 'x', 5]) expect(readTags(raw).size).toBe(0);
  });

  const TAGS: TagMap = new Map([
    ['nam:a', ['Metal', 'Rhythm']],
    ['nam:b', ['Metal']],
  ]);

  it('change for several assets at once', () => {
    const next = changeTags(TAGS, ['nam:a', 'nam:b', 'ir:1'], { add: ['Loud'], remove: ['metal'] });
    expect(Object.fromEntries(next)).toEqual({
      'nam:a': ['Loud', 'Rhythm'],
      'nam:b': ['Loud'],
      'ir:1': ['Loud'],
    });
    expect(TAGS.get('nam:b')).toEqual(['Metal']);
    // Nothing is kept of what has none.
    expect(changeTags(TAGS, ['nam:b'], { remove: ['Metal'] }).has('nam:b')).toBe(false);
  });

  it('are written as they are elsewhere', () => {
    const next = changeTags(new Map(), ['ir:1'], { add: ['metal', 'new'] }, ['Metal']);
    expect(next.get('ir:1')).toEqual(['Metal', 'new']);
  });

  it('are counted, favourites first', () => {
    const tagged = [
      { tags: ['Metal', 'Favourite'] },
      { tags: ['Clean', 'metal'] },
      { tags: ['Metal'] },
    ];
    expect(countTags(tagged)).toEqual([
      { tag: 'Favourite', count: 1 },
      { tag: 'Clean', count: 1 },
      { tag: 'Metal', count: 3 },
    ]);
    expect(hasTag({ tags: ['Metal'] }, 'METAL')).toBe(true);
    expect(hasTag({ tags: ['Metal'] }, 'Met')).toBe(false);
  });
});
