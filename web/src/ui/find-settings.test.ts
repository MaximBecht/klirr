import { describe, expect, it } from 'vitest';
import { findSettings, markWords, type SearchEntry, type SearchPage } from './find-settings';

const entry = (title: string, hint = '', keywords = ''): SearchEntry => ({ title, hint, keywords });
const PAGES: SearchPage[] = [
  {
    title: 'Device',
    group: 'Audio',
    entries: [
      entry('Input', 'What your guitar is plugged into.'),
      entry('Input channel'),
      entry('Maximum input level', 'What your interface clips at.', 'dBu'),
      entry('Test tone', 'A quiet tone, to check that sound comes out of the right output.'),
    ],
  },
  {
    title: 'Latency',
    group: 'Audio',
    entries: [entry('Buffer size', 'Smaller is faster.', 'crackle'), entry('Estimate')],
  },
  { title: 'Workspace', group: 'App', entries: [entry('Panels', 'Puts the library back.')] },
];

/** The results as `Page: entry, entry`, with a star at a page that is a result itself. */
const find = (query: string) =>
  findSettings(PAGES, query).map(({ page, isMatch, entries }) => {
    const p = PAGES[page];
    const names = entries.map((e) => p?.entries[e.entry]?.title).join(', ');
    return `${p?.title ?? ''}${isMatch ? '*' : ''}: ${names}`;
  });

describe('the search of the settings', () => {
  it('finds nothing for nothing, and for what is not there', () => {
    expect(find('  ')).toEqual([]);
    expect(find('zzz')).toEqual([]);
  });

  it('finds settings by title, the ones that begin with it first', () => {
    expect(find('input')).toEqual(['Device: Input, Input channel, Maximum input level']);
    expect(find('LEVEL')).toEqual(['Device: Maximum input level']);
  });

  it('puts the page with the best result first', () => {
    // A title that begins with it, before one that has it in the middle.
    expect(find('p')).toEqual([
      'Workspace*: Panels',
      'Device: Input, Input channel, Maximum input level',
    ]);
  });

  it('finds pages, by their group too', () => {
    expect(find('laten')).toEqual(['Latency*: ']);
    expect(find('audio')).toEqual(['Device*: ', 'Latency*: ']);
  });

  it('wants every word, of which some may be about the page', () => {
    expect(find('latency buffer')).toEqual(['Latency: Buffer size']);
    expect(find('size buff')).toEqual(['Latency: Buffer size']);
    expect(find('buffer channel')).toEqual([]);
  });

  it('finds the start of a word in hints and keywords, not the middle', () => {
    expect(find('dbu')).toEqual(['Device: Maximum input level']);
    expect(find('crack')).toEqual(['Latency: Buffer size']);
    expect(find('ackle')).toEqual([]);
    expect(find('itar')).toEqual([]);
  });

  it('says where in the hint it was, unless the title says it', () => {
    const excerpts = (query: string) =>
      findSettings(PAGES, query).flatMap((p) => p.entries.map((e) => e.excerpt));
    expect(excerpts('guitar')).toEqual(['What your guitar is plugged into.']);
    expect(excerpts('sound')).toEqual(['…to check that sound comes out of the right output.']);
    expect(excerpts('tone')).toEqual(['']);
    expect(excerpts('dbu')).toEqual(['']);
  });
});

describe('the marks in the results', () => {
  const show = (text: string, query: string, onlyStarts?: boolean) =>
    markWords(text, query, onlyStarts)
      .map((p) => (p.isMark ? `[${p.text}]` : p.text))
      .join('');

  it('are at every word of the search', () => {
    expect(show('Input channel', 'in')).toBe('[In]put channel');
    expect(show('Maximum input level', 'lev max')).toBe('[Max]imum input [lev]el');
    expect(show('Test tone', 'zzz')).toBe('Test tone');
    expect(show('Line of hints', 'in')).toBe('L[in]e of h[in]ts');
    expect(show('What is in it', 'i', true)).toBe('What [i]s [i]n [i]t');
  });
});
