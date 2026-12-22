import { describe, expect, it } from 'vitest';
import {
  arrange,
  countFilters,
  facetsOf,
  NO_FILTER,
  withoutLost,
  type PresetEntry,
  type PresetFilter,
} from './gallery-filter';

function entry(name: string, more: Partial<PresetEntry> = {}): PresetEntry {
  const { style = '', tags = [] } = more;
  return {
    id: name,
    name,
    category: [style, ...tags].join(' '),
    place: 'own',
    style,
    note: '',
    tags,
    isFavourite: false,
    saved: 0,
    about: '',
    canListen: false,
    source: {},
    ...more,
  };
}

const entries = [
  entry('Take 10', { tags: ['Live', 'lead'], saved: 1 }),
  entry('Take 2', { tags: ['live'], saved: 3, isFavourite: true }),
  entry('Bright', { tags: ['clean', 'Studio'], saved: 2, about: 'Compressor, Amp' }),
  entry('Crystal Clean', { place: 'klirr', style: 'Clean', isFavourite: true }),
  entry('Soaring Solo', { place: 'klirr', style: 'Lead' }),
];

const names = (filter: Partial<PresetFilter>, sort: 'name' | 'saved' = 'name') =>
  arrange(entries, { ...NO_FILTER, ...filter }, sort).map((g) => [
    g.place,
    ...g.entries.map((p) => p.name),
  ]);

describe('the filters of the presets', () => {
  it('put the user’s own first, by name or the last saved first', () => {
    const builtIn = ['klirr', 'Crystal Clean', 'Soaring Solo'];
    expect(names({})).toEqual([['own', 'Bright', 'Take 2', 'Take 10'], builtIn]);
    expect(names({}, 'saved')).toEqual([['own', 'Take 2', 'Bright', 'Take 10'], builtIn]);
  });

  it('find by place, favourite, sound and tags, all of them together', () => {
    expect(names({ place: 'klirr', favourites: true })).toEqual([['klirr', 'Crystal Clean']]);
    // A tag that is a kind of sound counts as one.
    expect(names({ style: 'clean' })).toEqual([
      ['own', 'Bright'],
      ['klirr', 'Crystal Clean'],
    ]);
    expect(names({ tags: ['live'] })).toEqual([['own', 'Take 2', 'Take 10']]);
    expect(names({ tags: ['live'], style: 'lead' })).toEqual([['own', 'Take 10']]);
    expect(names({ tags: ['live', 'studio'] })).toEqual([]);
  });

  it('search names, kinds, tags and what is in it, the best first', () => {
    expect(names({ text: 'cle' })).toEqual([[null, 'Bright', 'Crystal Clean']]);
    expect(names({ text: 'take' })).toEqual([[null, 'Take 2', 'Take 10']]);
    expect(names({ text: 'compr' })).toEqual([[null, 'Bright']]);
    expect(names({ text: 'live', favourites: true })).toEqual([[null, 'Take 2']]);
  });

  it('count what each choice would show', () => {
    const facets = facetsOf(entries, { ...NO_FILTER, tags: ['live'] });
    expect(facets).toMatchObject({ all: 5, favourites: 1, places: { own: 2, klirr: 0 } });
    expect(facets.styles.map((s) => [s.name, s.count])).toEqual([
      ['Clean', 0],
      ['Lead', 1],
    ]);
    expect(facets.tags.map((t) => [t.name, t.count])).toEqual([
      ['Live', 2],
      ['Studio', 0],
    ]);
    // The other choices for what is already chosen are still there.
    const { styles } = facetsOf(entries, { ...NO_FILTER, style: 'clean' });
    expect(styles.map((s) => s.count)).toEqual([2, 2]);
  });

  it('count themselves, and forget tags that are gone', () => {
    const filter = { ...NO_FILTER, text: 'x', place: 'own' as const, tags: ['live', 'gone'] };
    expect(countFilters(filter)).toBe(3);
    expect(withoutLost(filter, entries).tags).toEqual(['live']);
    expect(withoutLost(NO_FILTER, entries)).toBe(NO_FILTER);
  });
});
