// The tuner's logic, apart from the screen: from the engine's pitch readings to a note, how
// far off it is, and which string it belongs to. The pitch detection itself runs in the
// engine (klirr-dsp's `tuner` module); this side names and steadies what it hears.

/** Note names, sharps only (what most guitar tuners show). */
export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** Concert pitch: the A above middle C, in Hz. */
export const DEFAULT_REFERENCE = 440;
/** The range the reference can be set to, in Hz. */
export const REFERENCE_MIN = 430;
export const REFERENCE_MAX = 450;

/** Within this many cents a note counts as in tune. */
export const IN_TUNE_CENTS = 3;

const A4_MIDI = 69;

/** A note as a MIDI number (60 = middle C) with its name and octave, e.g. E2 = 40. */
export interface Note {
  midi: number;
  name: string;
  octave: number;
}

export function note(midi: number): Note {
  const m = Math.round(midi);
  return { midi: m, name: NOTE_NAMES[((m % 12) + 12) % 12] ?? '?', octave: Math.floor(m / 12) - 1 };
}

/** The pitch of `hz` as a fractional MIDI number, for a reference A4 of `reference` Hz. */
export function midiOf(hz: number, reference = DEFAULT_REFERENCE): number {
  return A4_MIDI + 12 * Math.log2(hz / reference);
}

/** The frequency of MIDI note `midi`, for a reference A4 of `reference` Hz. */
export function hzOf(midi: number, reference = DEFAULT_REFERENCE): number {
  return reference * 2 ** ((midi - A4_MIDI) / 12);
}

export interface Tuning {
  id: string;
  name: string;
  /** The open strings, lowest first, as MIDI numbers. Empty for chromatic. */
  strings: number[];
}

/** Chromatic first: any note, the nearest semitone is the target. */
export const TUNINGS: readonly Tuning[] = [
  { id: 'chromatic', name: 'Chromatic', strings: [] },
  { id: 'standard', name: 'Standard (E A D G B E)', strings: [40, 45, 50, 55, 59, 64] },
  { id: 'drop-d', name: 'Drop D (D A D G B E)', strings: [38, 45, 50, 55, 59, 64] },
  { id: 'e-flat', name: 'E♭ standard (half step down)', strings: [39, 44, 49, 54, 58, 63] },
  { id: 'd-standard', name: 'D standard (whole step down)', strings: [38, 43, 48, 53, 57, 62] },
  { id: 'drop-c', name: 'Drop C (C G C F A D)', strings: [36, 43, 48, 53, 57, 62] },
  { id: 'dadgad', name: 'DADGAD', strings: [38, 45, 50, 55, 57, 62] },
  { id: 'open-g', name: 'Open G (D G D G B D)', strings: [38, 43, 50, 55, 59, 62] },
  { id: 'seven', name: '7-string (B E A D G B E)', strings: [35, 40, 45, 50, 55, 59, 64] },
];

export function findTuning(id: string): Tuning {
  return TUNINGS.find((t) => t.id === id) ?? (TUNINGS[1] as Tuning);
}

/** What the tuner shows for one pitch. */
export interface Target {
  /** The note to tune to. */
  note: Note;
  /** Index of that note's string in the tuning; null for chromatic. */
  string: number | null;
  /** How far the pitch is from the target, in cents (negative: flat, tune up). */
  cents: number;
}

/**
 * The note `hz` should be tuned to: the nearest semitone (chromatic), or the nearest open
 * string of the tuning, however far off (a string a whole step flat still points at its
 * own note, with a large negative cents value).
 */
export function target(hz: number, tuning: Tuning, reference = DEFAULT_REFERENCE): Target {
  const m = midiOf(hz, reference);
  if (tuning.strings.length === 0) {
    const n = note(m);
    return { note: n, string: null, cents: (m - n.midi) * 100 };
  }
  let best = 0;
  tuning.strings.forEach((s, i) => {
    if (Math.abs(m - s) < Math.abs(m - (tuning.strings[best] ?? s))) best = i;
  });
  const s = tuning.strings[best] ?? 0;
  return { note: note(s), string: best, cents: (m - s) * 100 };
}

/** How long a reading stays on screen after the note has died away, in ms. */
export const HOLD_MS = 1500;
/** Time constant of the smoothing, in ms: steadies the needle without making it lag. */
const SMOOTH_MS = 90;
/** A reading this far from the current one is a new note, not a wobble. */
const JUMP_CENTS = 40;
/** A new note is taken only once two readings in a row agree on it (within this). */
const CONFIRM_CENTS = 25;

/** The steadied pitch to show. */
export interface Reading {
  hz: number;
  /** Whether the note is still sounding; false while a reading is held after it stopped. */
  live: boolean;
}

/**
 * Steadies the engine's readings (about 30 a second) for display: averages small wobbles,
 * follows a new note at once, ignores a single stray reading (an octave jump during the
 * attack), and keeps the last note on screen for a moment once it has died away.
 */
export class PitchSmoother {
  private hz = 0;
  private lastHeard = -Infinity;
  private lastTime = 0;
  private candidate = 0;

  /** Feeds one reading from the engine: `hz` is 0 for none. `now` in ms. */
  push(hz: number, now: number): void {
    const dt = Math.max(0, now - this.lastTime);
    this.lastTime = now;
    if (!(hz > 0) || !Number.isFinite(hz)) {
      this.candidate = 0;
      return;
    }
    const fresh = this.hz === 0 || now - this.lastHeard > HOLD_MS;
    this.lastHeard = now;
    if (fresh) {
      this.hz = hz;
      this.candidate = 0;
      return;
    }
    if (Math.abs(cents(hz, this.hz)) > JUMP_CENTS) {
      if (this.candidate > 0 && Math.abs(cents(hz, this.candidate)) < CONFIRM_CENTS) {
        this.hz = hz;
        this.candidate = 0;
      } else {
        this.candidate = hz;
      }
      return;
    }
    this.candidate = 0;
    // Exponential smoothing in cents (log frequency), so it is even across the neck.
    const k = 1 - Math.exp(-dt / SMOOTH_MS);
    this.hz *= 2 ** ((k * cents(hz, this.hz)) / 1200);
  }

  /** What to show at `now`; null once nothing has been heard for a while. */
  reading(now: number): Reading | null {
    if (this.hz === 0 || now - this.lastHeard > HOLD_MS) return null;
    // Readings arrive ~30 times a second; a gap of a few means the note has stopped.
    return { hz: this.hz, live: now - this.lastHeard < 120 };
  }

  reset(): void {
    this.hz = 0;
    this.candidate = 0;
    this.lastHeard = -Infinity;
  }
}

/** Cents from `b` to `a`. */
export function cents(a: number, b: number): number {
  return 1200 * Math.log2(a / b);
}

/** The tuner's own settings, remembered locally (they are not part of a sound). */
export interface TunerPrefs {
  tuning: string;
  reference: number;
  mute: boolean;
}

const PREFS_KEY = 'klirr.tuner.v1';

export function loadTunerPrefs(storage: Storage | undefined): TunerPrefs {
  const prefs: TunerPrefs = { tuning: 'standard', reference: DEFAULT_REFERENCE, mute: true };
  try {
    const raw: unknown = JSON.parse(storage?.getItem(PREFS_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      if (typeof r.tuning === 'string') prefs.tuning = findTuning(r.tuning).id;
      if (typeof r.reference === 'number' && Number.isFinite(r.reference))
        prefs.reference = Math.min(REFERENCE_MAX, Math.max(REFERENCE_MIN, r.reference));
      if (typeof r.mute === 'boolean') prefs.mute = r.mute;
    }
  } catch {
    // Unreadable: the defaults.
  }
  return prefs;
}

export function saveTunerPrefs(storage: Storage | undefined, prefs: TunerPrefs): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or blocked: not worth bothering the player about.
  }
}
