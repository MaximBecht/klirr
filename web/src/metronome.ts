// The metronome's logic, apart from the screen: what it plays, how that is kept, and the tempo from
// taps. The clicks themselves are made in the engine (klirr-dsp's `metronome` module).

/** What the engine's metronome plays. */
export interface Rhythm {
  bpm: number;
  /** Beats in a bar; the first is accented, if there is more than one. */
  beats: number;
  /** Clicks to a beat. */
  clicks: number;
  /** How loud, 0..1. */
  level: number;
}

/** The engine's ranges. */
export const BPM_MIN = 30;
export const BPM_MAX = 300;
export const BEATS_MAX = 12;

/** What can be clicked in a beat; the first is one click, and so on. */
export const CLICKS = ['Quarters', 'Eighths', 'Triplets', 'Sixteenths'] as const;

/** The metronome's own settings, remembered locally (they are not part of a sound). */
export interface MetronomePrefs {
  bpm: number;
  beats: number;
  clicks: number;
  /** 0..1, as the knob shows it. */
  volume: number;
}

export const DEFAULT_PREFS: Readonly<MetronomePrefs> = {
  bpm: 120,
  beats: 4,
  clicks: 1,
  volume: 0.7,
};

const PREFS_KEY = 'klirr.metronome.v1';

const within = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A tempo that can be set: a whole number in the range. */
export const toBpm = (v: number) => within(Math.round(v), BPM_MIN, BPM_MAX);

/** The settings as the engine takes them. Half the knob is to sound like half as loud. */
export function toRhythm({ bpm, beats, clicks, volume }: MetronomePrefs): Rhythm {
  return { bpm, beats, clicks, level: volume ** 2 };
}

export function loadMetronomePrefs(storage: Storage | undefined): MetronomePrefs {
  const prefs = { ...DEFAULT_PREFS };
  try {
    const raw: unknown = JSON.parse(storage?.getItem(PREFS_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
      if (isNumber(r.bpm)) prefs.bpm = toBpm(r.bpm);
      if (isNumber(r.beats)) prefs.beats = within(Math.round(r.beats), 1, BEATS_MAX);
      if (isNumber(r.clicks)) prefs.clicks = within(Math.round(r.clicks), 1, CLICKS.length);
      if (isNumber(r.volume)) prefs.volume = within(r.volume, 0, 1);
    }
  } catch {
    // Unreadable: the defaults.
  }
  return prefs;
}

export function saveMetronomePrefs(storage: Storage | undefined, prefs: MetronomePrefs): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or blocked: not worth bothering the player about.
  }
}

/** Longer than this between two taps, in ms, is a new start: slower than the slowest tempo. */
const TAP_PAUSE = 1.2 * (60_000 / BPM_MIN);
/** Taps that count: enough to even out the hand, few enough to follow a new tempo. */
const TAPS = 6;

/** Finds the tempo of taps. */
export class TapTempo {
  private taps: number[] = [];

  /** Takes a tap at `now`, in ms; the tempo, or null after the first one. */
  tap(now: number): number | null {
    const last = this.taps.at(-1);
    if (last !== undefined && now - last > TAP_PAUSE) this.taps = [];
    this.taps.push(now);
    this.taps = this.taps.slice(-TAPS);
    const [first] = this.taps;
    if (first === undefined || this.taps.length < 2 || now <= first) return null;
    return toBpm((60_000 * (this.taps.length - 1)) / (now - first));
  }
}
