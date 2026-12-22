// Searching the Add menu.

export interface Searchable {
  category: string;
  name: string;
  /** What it does, in a sentence. */
  about?: string;
}

/**
 * The entries that have every word of `text` in their category or name, in any order and not
 * necessarily whole: `ped del` finds Pedal ▸ Delay. The start of a word in what is said about an
 * entry counts too: `echo` finds the Delay. The best come first, else the order stays: names that
 * start with the text, then words that do, and last what only its description has.
 */
export function search<T extends Searchable>(entries: readonly T[], text: string): T[] {
  const words = split(text);
  if (words.length === 0) return [...entries];
  const start = words.join(' ');
  const found = entries.flatMap((entry) => {
    const name = split(entry.name);
    const all = [...split(entry.category), ...name];
    if (!words.every((w) => all.some((a) => a.includes(w)))) {
      const about = (entry.about ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u);
      // Not in the middle of a word: that would find too much in a sentence.
      const isFound = words.every(
        (w) => all.some((a) => a.includes(w)) || about.some((a) => a.startsWith(w)),
      );
      return isFound ? [{ entry, rank: 3 }] : [];
    }
    const starts = words.every((w) => all.some((a) => a.startsWith(w)));
    return [{ entry, rank: name.join(' ').startsWith(start) ? 0 : starts ? 1 : 2 }];
  });
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.entry);
}

function split(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s▸]+/u)
    .filter((w) => w !== '');
}
