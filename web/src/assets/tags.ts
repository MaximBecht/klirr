// The user's tags: how the library is organised. One asset can have several, which it could not
// be in several folders. They are kept by the asset's key, and a file's id comes from what is in
// it, so its tags stay with it when it is renamed or moved.
//
// The tags of a preset are not here: they are kept with the preset.

export const MAX_TAG = 24;

/** The tag that the star stands for. In all else it is one like any other. */
export const FAVOURITE = 'Favourite';

/** In a filter: assets without any tag. */
export const NO_TAG = '';

/** The tags of assets, by the asset's key. */
export type TagMap = ReadonlyMap<string, readonly string[]>;

const order = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Two tags are the same if this is. */
export const tagKey = (tag: string) => tag.toLowerCase();

/** A tag as it is kept; empty if nothing is left of it. */
export function cleanTag(text: string): string {
  const letters = Array.from(text.trim().replace(/\s+/gu, ' '));
  return letters.slice(0, MAX_TAG).join('').trim();
}

/** Tags as they are kept, of whatever was stored: each once, however it is written, and sorted. */
export function cleanTags(raw: unknown): string[] {
  const tags = new Map<string, string>();
  for (const t of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const tag = typeof t === 'string' ? cleanTag(t) : '';
    if (tag !== '' && !tags.has(tagKey(tag))) tags.set(tagKey(tag), tag);
  }
  return [...tags.values()].sort(order.compare);
}

/** Reads the stored tags. */
export function readTags(raw: unknown): TagMap {
  if (typeof raw !== 'object' || raw === null) return new Map();
  return new Map(
    Object.entries(raw)
      .map(([key, tags]) => [key, cleanTags(tags)] as const)
      .filter(([, tags]) => tags.length > 0),
  );
}

/** The tags as they are stored. */
export const storedTags = (tags: TagMap): object => Object.fromEntries(tags);

export interface TagChange {
  add?: readonly string[];
  remove?: readonly string[];
}

/**
 * Changes the tags of the assets with these keys. A tag that is `known` already is written as it
 * is there: "metal" is no second tag beside "Metal".
 */
export function changeTags(
  tags: TagMap,
  keys: Iterable<string>,
  { add = [], remove = [] }: TagChange,
  known: Iterable<string> = [],
): TagMap {
  const spelling = new Map([...known].map((t) => [tagKey(t), t]));
  const added = cleanTags(add).map((t) => spelling.get(tagKey(t)) ?? t);
  const removed = new Set(remove.map(tagKey));
  const next = new Map(tags);
  for (const key of keys) {
    const kept = (tags.get(key) ?? []).filter((t) => !removed.has(tagKey(t)));
    const now = cleanTags([...kept, ...added]);
    if (now.length > 0) next.set(key, now);
    else next.delete(key);
  }
  return next;
}

/** The tags that these have, and how many have each: the star's first, then by name. */
export function countTags(
  tagged: Iterable<{ tags: readonly string[] }>,
): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const { tags } of tagged) {
    for (const tag of tags) {
      const known = counts.get(tagKey(tag));
      if (known) known.count += 1;
      else counts.set(tagKey(tag), { tag, count: 1 });
    }
  }
  const first = (tag: string) => (tagKey(tag) === tagKey(FAVOURITE) ? 0 : 1);
  return [...counts.values()].sort(
    (a, b) => first(a.tag) - first(b.tag) || order.compare(a.tag, b.tag),
  );
}

export const hasTag = ({ tags }: { tags: readonly string[] }, tag: string) =>
  tags.some((t) => tagKey(t) === tagKey(tag));
