// Which presets the gallery shows, and in what order. The kinds of sound that come with Klirr are
// tags, too: a preset that the user has tagged "Clean" is among the clean sounds.

import { byName } from '../presets';
import { search, type Searchable } from './search';

/** Where a preset is from. */
export type PresetPlace = 'own' | 'klirr';

export interface PresetEntry extends Searchable {
  id: string;
  place: PresetPlace;
  /** The kind of sound, in a word or two; empty if only the user's tags say it. */
  style: string;
  /** What it is, if it is not a rig. */
  note: string;
  tags: readonly string[];
  isFavourite: boolean;
  /** When it was saved last, in ms; 0 if nobody knows. */
  saved: number;
  about: string;
  /** Whether there is a sample player in it, to hear it without a guitar. */
  canListen: boolean;
  /** What its picture is drawn from: another object if that has changed. */
  source: object;
}

export interface PresetFilter {
  text: string;
  place: PresetPlace | null;
  favourites: boolean;
  /** A kind of sound, as in `keyOf`. */
  style: string | null;
  /** Tags it must all have, as in `keyOf`. */
  tags: readonly string[];
}

export const NO_FILTER: PresetFilter = {
  text: '',
  place: null,
  favourites: false,
  style: null,
  tags: [],
};

export type PresetSort = 'name' | 'saved';

/** How the presets are shown; kept between visits. */
export interface PresetView {
  layout: 'cards' | 'list';
  sort: PresetSort;
}

/** Tags are the same whatever their case. */
export const keyOf = (tag: string) => tag.toLowerCase();

/** One choice of the filters, and how many presets there are with it and the other filters. */
export interface Facet {
  key: string;
  name: string;
  count: number;
}

export interface Facets {
  all: number;
  favourites: number;
  places: Readonly<Record<PresetPlace, number>>;
  styles: readonly Facet[];
  tags: readonly Facet[];
}

const hasStyle = (p: PresetEntry, style: string) =>
  keyOf(p.style) === style || p.tags.some((t) => keyOf(t) === style);

function passes(p: PresetEntry, f: PresetFilter): boolean {
  return (
    (f.place === null || p.place === f.place) &&
    (!f.favourites || p.isFavourite) &&
    (f.style === null || hasStyle(p, f.style)) &&
    f.tags.every((tag) => p.tags.some((t) => keyOf(t) === tag))
  );
}

/** How many filters there are; the search is none. */
export function countFilters(f: PresetFilter): number {
  return Number(f.place !== null) + Number(f.favourites) + Number(f.style !== null) + f.tags.length;
}

/** What there is to choose from. A tag that is a kind of sound is only there as such. */
export function facetsOf(entries: readonly PresetEntry[], filter: PresetFilter): Facets {
  const styles = new Map<string, Facet>();
  for (const { style } of entries) {
    const key = keyOf(style);
    if (style !== '' && !styles.has(key)) styles.set(key, { key, name: style, count: 0 });
  }
  const tags = new Map<string, Facet>();
  for (const name of entries.flatMap((p) => p.tags)) {
    const key = keyOf(name);
    if (!styles.has(key) && !tags.has(key)) tags.set(key, { key, name, count: 0 });
  }
  const found = search(entries, filter.text);
  const count = (f: PresetFilter) => found.filter((p) => passes(p, f)).length;
  for (const p of found) {
    if (passes(p, { ...filter, style: null })) {
      for (const s of styles.values()) if (hasStyle(p, s.key)) s.count++;
    }
    if (passes(p, filter)) {
      for (const name of p.tags) {
        const tag = tags.get(keyOf(name));
        if (tag) tag.count++;
      }
    }
  }
  const sorted = (list: Map<string, Facet>) =>
    [...list.values()].sort((a, b) => byName(a.name, b.name));
  return {
    all: found.length,
    favourites: count({ ...filter, favourites: true }),
    places: {
      own: count({ ...filter, place: 'own' }),
      klirr: count({ ...filter, place: 'klirr' }),
    },
    styles: sorted(styles),
    tags: sorted(tags),
  };
}

/** The filter without tags that no preset has any more. */
export function withoutLost(filter: PresetFilter, entries: readonly PresetEntry[]): PresetFilter {
  const known = new Set(entries.flatMap((p) => p.tags.map(keyOf)));
  const tags = filter.tags.filter((t) => known.has(t));
  return tags.length === filter.tags.length ? filter : { ...filter, tags };
}

/**
 * What to show, from the top down: the user's own and what comes with Klirr, or, where something
 * is searched for, all in one, the best first.
 */
export function arrange(
  entries: readonly PresetEntry[],
  filter: PresetFilter,
  sort: PresetSort,
): { place: PresetPlace | null; entries: PresetEntry[] }[] {
  const inOrder = entries
    .filter((p) => passes(p, filter))
    .sort((a, b) => (sort === 'saved' ? b.saved - a.saved : 0) || byName(a.name, b.name));
  const isSearch = filter.text.trim() !== '';
  const groups = isSearch
    ? [{ place: null, entries: search(inOrder, filter.text) }]
    : (['own', 'klirr'] as const).map((place) => ({
        place,
        entries: inOrder.filter((p) => p.place === place),
      }));
  return groups.filter((g) => g.entries.length > 0);
}
