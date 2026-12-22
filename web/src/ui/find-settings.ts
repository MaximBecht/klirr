// The search of a window with pages (`paged-window.ts`): what it finds, and in what order.

export interface SearchEntry {
  title: string;
  /** What is said about it. */
  hint: string;
  /** Other words for it, which are not shown. */
  keywords: string;
}

export interface SearchPage {
  title: string;
  group: string;
  entries: readonly SearchEntry[];
}

export interface FoundEntry {
  /** Its number on the page. */
  entry: number;
  /** The part of the hint that it was found by, if its title does not say why it is here. */
  excerpt: string;
}

export interface FoundPage {
  /** Its number. */
  page: number;
  /** Whether the page itself is a result, and not only something on it. */
  isMatch: boolean;
  entries: FoundEntry[];
}

/** A piece of a text, and whether the search was for it. */
export interface Piece {
  text: string;
  isMark: boolean;
}

/** How much of a hint is shown before the word that was found, in letters. */
const BEFORE = 16;

/** The words of a search. */
export function wordsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w !== '');
}

/**
 * What has every word of `query`, by page. In a title any part of a word counts; in a hint or a
 * keyword only its start does, as sentences have too much in the middle of their words. The name
 * of the page counts for what is on it, too: `latency buffer` finds the buffer.
 *
 * The pages with the best results come first, and so do the best on each page: those found by
 * title, first the ones that begin with it. Else the order stays.
 */
export function findSettings(pages: readonly SearchPage[], query: string): FoundPage[] {
  const words = wordsOf(query);
  if (words.length === 0) return [];
  const found = pages.flatMap((p, page) => {
    const place = `${p.title} ${p.group}`.toLowerCase();
    const isMatch = words.every((w) => place.includes(w));
    const entries = p.entries.flatMap((e, entry) => {
      const rank = rankOf(e, words, place);
      if (rank === null) return [];
      const inTitle = words.some((w) => e.title.toLowerCase().includes(w));
      return [{ rank, entry, excerpt: inTitle ? '' : excerptOf(e.hint, words) }];
    });
    if (!isMatch && entries.length === 0) return [];
    entries.sort((a, b) => a.rank - b.rank);
    const own = isMatch ? titleRank(p.title, words) : Infinity;
    return [{ rank: Math.min(own, ...entries.map((e) => e.rank)), page, isMatch, entries }];
  });
  found.sort((a, b) => a.rank - b.rank);
  return found.map(({ page, isMatch, entries }) => ({
    page,
    isMatch,
    entries: entries.map(({ entry, excerpt }) => ({ entry, excerpt })),
  }));
}

/** How well an entry fits, 0 for the best; null if it does not. */
function rankOf(e: SearchEntry, words: readonly string[], place: string): number | null {
  const title = e.title.toLowerCase();
  const more = `${e.hint} ${e.keywords}`;
  const inTitle = words.filter((w) => title.includes(w));
  const inMore = words.filter((w) => startOf(more, w) >= 0);
  // Something has to be about the entry, not only about its page.
  if (inTitle.length + inMore.length === 0) return null;
  if (!words.every((w) => inTitle.includes(w) || inMore.includes(w) || place.includes(w)))
    return null;
  return inTitle.length > 0 ? titleRank(e.title, words) : 3;
}

/** 0 if the title begins with one of the words, 1 if a word of it does, else 2. */
function titleRank(title: string, words: readonly string[]): number {
  const starts = words.map((w) => startOf(title, w));
  return starts.includes(0) ? 0 : starts.some((at) => at > 0) ? 1 : 2;
}

/** Where a word of `text` begins with `word`; -1 if none does. */
function startOf(text: string, word: string): number {
  const lower = text.toLowerCase();
  for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(lower.charAt(at - 1))) return at;
  }
  return -1;
}

/** The hint from shortly before the first of the words on; empty if none is in it. */
function excerptOf(hint: string, words: readonly string[]): string {
  const at = Math.min(...words.map((w) => startOf(hint, w)).filter((i) => i >= 0));
  if (at === Infinity) return '';
  if (at <= BEFORE) return hint;
  const from = hint.indexOf(' ', at - BEFORE - 1) + 1;
  return `…${hint.slice(Math.min(from, at))}`;
}

/** Splits a text at the words of the search, to mark them. */
export function markWords(text: string, query: string, onlyStarts = false): Piece[] {
  const lower = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const w of wordsOf(query)) {
    for (let at = lower.indexOf(w); at >= 0; at = lower.indexOf(w, at + 1)) {
      const isStart = at === 0 || !/[\p{L}\p{N}]/u.test(lower.charAt(at - 1));
      if (isStart || !onlyStarts) marked.fill(true, at, at + w.length);
    }
  }
  const pieces: Piece[] = [];
  for (let i = 0; i < text.length; i++) {
    const isMark = marked[i] === true;
    const last = pieces.at(-1);
    if (last?.isMark === isMark) last.text += text.charAt(i);
    else pieces.push({ text: text.charAt(i), isMark });
  }
  return pieces;
}
