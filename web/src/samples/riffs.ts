// The riffs that come with Klirr, written for it. Each is a few whole bars, to go round and round.

import type { Note, Riff } from './synth';

/** Notes of the same length one after the other, `[string, fret]` each, that ring until `until`. */
function arpeggio(at: number, step: number, until: number, tab: readonly [number, number][]) {
  return tab.map(([string, fret], i): Note => {
    const start = at + i * step;
    // The next note on the same string ends this one.
    const again = tab.findIndex(([s], j) => j > i && s === string);
    const end = again < 0 ? until : at + again * step;
    // The bass note and the beats a little harder.
    const force = i === 0 ? 0.9 : i % 2 === 0 ? 0.72 : 0.6;
    return { string, fret, at: start, length: end - start, force };
  });
}

/** A chord, strummed down from the lowest string: `[string, fret]` each. */
function strum(at: number, length: number, tab: readonly [number, number][], force = 0.9): Note[] {
  return tab.map(([string, fret], i) => {
    const late = i * 0.012;
    return { string, fret, at: at + late, length: length - late, force };
  });
}

/** A power chord on the string of its root. */
const power = (at: number, length: number, string: number, fret: number, force = 1) =>
  strum(
    at,
    length,
    [
      [string, fret],
      [string - 1, fret + 2],
      [string - 2, fret + 2],
    ],
    force,
  );

/** Four bars that ring out, for a clean amp. */
export const ARPEGGIO: Riff = {
  tempo: 88,
  beats: 16,
  notes: [
    // Em9, Cmaj7, G, Dsus2
    ...arpeggio(0, 0.5, 4, [
      [6, 0],
      [5, 2],
      [4, 4],
      [3, 0],
      [2, 0],
      [3, 0],
      [4, 4],
      [1, 0],
    ]),
    ...arpeggio(4, 0.5, 8, [
      [5, 3],
      [4, 2],
      [3, 0],
      [2, 0],
      [1, 3],
      [2, 0],
      [3, 0],
      [1, 0],
    ]),
    ...arpeggio(8, 0.5, 12, [
      [6, 3],
      [4, 0],
      [3, 0],
      [2, 3],
      [1, 3],
      [2, 3],
      [3, 0],
      [2, 0],
    ]),
    ...arpeggio(12, 0.5, 16, [
      [4, 0],
      [3, 2],
      [2, 3],
      [1, 0],
      [1, 2],
      [1, 0],
      [2, 3],
      [3, 2],
    ]),
  ],
};

/** The first bar of the blues, which comes back in the third. */
const call = (at: number): Note[] => [
  ...strum(at, 0.85, [
    [5, 0],
    [4, 2],
  ]),
  { string: 5, fret: 0, at: at + 1, length: 0.3, force: 0.6, muted: true },
  { string: 5, fret: 3, at: at + 1.5, length: 0.5 },
  { string: 4, fret: 0, at: at + 2, length: 0.5, force: 0.9 },
  { string: 5, fret: 3, at: at + 2.5, length: 0.45, force: 0.7 },
  { string: 5, fret: 0, at: at + 3, length: 0.45 },
  { string: 6, fret: 3, at: at + 3.5, length: 0.5 },
];

/** A shuffle in A with an answer at the end, for an amp on the edge. */
export const BLUES: Riff = {
  tempo: 108,
  beats: 16,
  swing: 0.63,
  notes: [
    ...call(0),
    ...strum(4, 0.85, [
      [5, 0],
      [4, 2],
    ]),
    { string: 6, fret: 3, at: 5, length: 0.4, force: 0.7 },
    { string: 5, fret: 0, at: 5.5, length: 0.45 },
    ...strum(6, 0.9, [
      [4, 0],
      [3, 2],
    ]),
    ...strum(7, 0.45, [
      [5, 3],
      [4, 5],
    ]),
    { string: 5, fret: 0, at: 7.5, length: 0.45, force: 0.7 },
    ...call(8),
    { string: 3, fret: 7, at: 12, length: 0.95, bend: 2, force: 1 },
    { string: 3, fret: 5, at: 13, length: 0.5 },
    { string: 4, fret: 7, at: 13.5, length: 0.5 },
    { string: 4, fret: 5, at: 14, length: 0.5, force: 0.7 },
    { string: 4, fret: 7, at: 14.5, length: 1.4, vibrato: true, force: 0.95 },
  ],
};

/** The same note over and over, damped: `length` beats each. */
const chug = (at: number, length: number, count: number, string = 6, fret = 0): Note[] =>
  Array.from({ length: count }, (_, i) => ({
    string,
    fret,
    at: at + i * length,
    length: length * 0.92,
    muted: true,
    force: i === 0 ? 1 : 0.8,
  }));

const gallop = (at: number): Note[] => [
  ...power(at, 0.48, 6, 0),
  ...chug(at + 0.5, 0.25, 2),
  ...chug(at + 1, 0.5, 1),
  ...power(at + 1.5, 0.48, 6, 1),
  ...chug(at + 2, 0.25, 2),
  ...chug(at + 2.5, 0.5, 1),
];

/** Damped low strings and power chords, for high gain. */
export const HEAVY: Riff = {
  tempo: 126,
  beats: 16,
  notes: [
    ...gallop(0),
    ...power(3, 0.48, 6, 3),
    ...power(3.5, 0.48, 6, 1),
    ...gallop(4),
    ...power(7, 0.48, 6, 6),
    ...power(7.5, 0.48, 6, 5),
    ...gallop(8),
    ...power(11, 0.48, 6, 3),
    ...power(11.5, 0.48, 6, 1),
    ...power(12, 0.96, 5, 3),
    ...power(13, 0.96, 5, 2),
    ...chug(14, 0.25, 4),
    ...power(15, 0.96, 6, 1),
  ],
};

// ── Nordlicht ──────────────────────────────────────────────
//
// One piece in four parts, to play at once: E minor, eight bars, a chord each: Em C G D, Em C Am B.
// They are equally long, so they stay together as they go round.

const NORDLICHT = { tempo: 120, beats: 32 } as const;

/** A bar of the rhythm: the chord, damped eighths on its root, and the chord again, ahead of time. */
const drive = (bar: number, string: number, fret: number): Note[] => {
  const at = bar * 4;
  return [
    ...power(at, 0.95, string, fret),
    ...chug(at + 1, 0.5, 2, string, fret),
    ...power(at + 2, 0.48, string, fret, 0.9),
    ...chug(at + 2.5, 0.5, 2, string, fret),
    ...power(at + 3.5, 0.48, string, fret, 0.9),
  ];
};

export const NORDLICHT_RHYTHM: Riff = {
  ...NORDLICHT,
  notes: [
    ...drive(0, 6, 0),
    ...drive(1, 5, 3),
    ...drive(2, 6, 3),
    ...drive(3, 5, 5),
    ...drive(4, 6, 0),
    ...drive(5, 5, 3),
    ...drive(6, 5, 0),
    // The last bar stops, and runs into the first.
    ...power(28, 1.45, 5, 2),
    ...power(29.5, 0.48, 5, 2, 0.9),
    ...power(30, 0.95, 5, 2),
    ...chug(31, 0.25, 4, 5, 2),
  ],
};

/** A tune: `[string, fret, length]` each, one after the other. Long notes get a vibrato. */
function tune(tab: readonly (readonly [number, number, number, Partial<Note>?])[]): Note[] {
  let at = 0;
  return tab.map(([string, fret, length, more]) => {
    const note = { string, fret, at, length: length * 0.98, force: length < 1 ? 0.75 : 0.95 };
    at += length;
    return { ...note, vibrato: length >= 2, ...more };
  });
}

const BEND = { bend: 2 } as const;

/** The upper voice of the two leads. */
export const NORDLICHT_LEAD: Riff = {
  ...NORDLICHT,
  notes: tune([
    // G A B, C B G, D C B, A B C A B
    ...([
      [2, 8, 1.5],
      [2, 10, 0.5],
      [2, 12, 2],
    ] as const),
    ...([
      [1, 8, 1.5],
      [1, 7, 0.5],
      [2, 8, 2],
    ] as const),
    ...([
      [1, 8, 1.5, BEND],
      [1, 8, 0.5],
      [1, 7, 2],
    ] as const),
    ...([
      [2, 10, 1],
      [2, 12, 0.5],
      [1, 8, 0.5],
      [2, 10, 1.5],
      [2, 12, 0.5],
    ] as const),
    // E D E, G F♯ E D, C D E, F♯ E D♯
    ...([
      [1, 12, 1.5],
      [1, 10, 0.5],
      [1, 12, 2],
    ] as const),
    ...([
      [1, 15, 1],
      [1, 14, 0.5],
      [1, 12, 1.5],
      [1, 10, 1],
    ] as const),
    ...([
      [1, 8, 1],
      [1, 10, 1],
      [1, 10, 2, BEND],
    ] as const),
    ...([
      [1, 14, 1.5],
      [1, 12, 0.5],
      [1, 11, 2],
    ] as const),
  ]),
};

/** The lower voice: the same tune, mostly a third below. */
export const NORDLICHT_SECOND: Riff = {
  ...NORDLICHT,
  notes: tune([
    // E F♯ G, A G E, B A G, F♯ G A F♯ G
    ...([
      [2, 5, 1.5],
      [2, 7, 0.5],
      [2, 8, 2],
    ] as const),
    ...([
      [2, 10, 1.5],
      [2, 8, 0.5],
      [2, 5, 2],
    ] as const),
    ...([
      [2, 10, 1.5, BEND],
      [2, 10, 0.5],
      [2, 8, 2],
    ] as const),
    ...([
      [2, 7, 1],
      [2, 8, 0.5],
      [2, 10, 0.5],
      [2, 7, 1.5],
      [2, 8, 0.5],
    ] as const),
    // Sixths: G F♯ G. Then thirds again: E D C B, A B C, D♯ C♯ B
    ...([
      [2, 8, 1.5],
      [2, 7, 0.5],
      [2, 8, 2],
    ] as const),
    ...([
      [1, 12, 1],
      [1, 10, 0.5],
      [1, 8, 1.5],
      [1, 7, 1],
    ] as const),
    ...([
      [2, 10, 1],
      [2, 12, 1],
      [2, 13, 2],
    ] as const),
    ...([
      [1, 11, 1.5],
      [1, 9, 0.5],
      [1, 7, 2],
    ] as const),
  ]),
};

/** A bar of eighths over a chord. */
const picked = (bar: number, tab: readonly [number, number][]) =>
  arpeggio(bar * 4, 0.5, bar * 4 + 4, tab);

export const NORDLICHT_CLEAN: Riff = {
  ...NORDLICHT,
  notes: [
    ...picked(0, [
      [6, 0],
      [4, 2],
      [3, 0],
      [2, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 2],
    ]),
    ...picked(1, [
      [5, 3],
      [4, 2],
      [3, 0],
      [2, 3],
      [1, 0],
      [2, 3],
      [3, 0],
      [4, 2],
    ]),
    ...picked(2, [
      [6, 3],
      [4, 0],
      [3, 0],
      [2, 3],
      [1, 3],
      [2, 3],
      [3, 0],
      [4, 0],
    ]),
    ...picked(3, [
      [4, 0],
      [3, 2],
      [2, 3],
      [1, 2],
      [2, 3],
      [3, 2],
      [2, 3],
      [1, 2],
    ]),
    ...picked(4, [
      [6, 0],
      [4, 2],
      [3, 0],
      [2, 0],
      [1, 3],
      [2, 0],
      [3, 0],
      [2, 0],
    ]),
    ...picked(5, [
      [5, 3],
      [4, 2],
      [3, 0],
      [2, 3],
      [1, 3],
      [2, 3],
      [3, 0],
      [4, 2],
    ]),
    ...picked(6, [
      [5, 0],
      [4, 2],
      [3, 0],
      [2, 1],
      [1, 0],
      [2, 1],
      [3, 0],
      [4, 2],
    ]),
    ...picked(7, [
      [5, 2],
      [4, 4],
      [3, 4],
      [2, 4],
      [1, 2],
      [2, 4],
      [3, 4],
      [4, 4],
    ]),
  ],
};
