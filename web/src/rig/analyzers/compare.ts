// What the Compare analyzer shows: how two signals, A and B, differ in level, tone and timing.

import { Fft } from './fft';
import { finite } from './samples';
import { FLOOR_DB } from './spectrum';

/** How far apart the frequencies may be at most that are told from each other, in Hz. */
const RESOLUTION_HZ = 6;
/** What everything is averaged over, in seconds in which there is a signal. */
const AVERAGE_S = 1.5;
/** Nothing quieter is a signal, as power: -80 dB. */
const QUIET = 1e-8;
/** One signal is missing if it is below this (-100 dB) while the other is above that (-50 dB). */
const MISSING = 1e-10;
const THERE = 1e-5;
/** The width of the bands the tone is compared in, in octaves. */
const BAND_OCTAVES = 1 / 6;
/** How far one signal may be behind the other, in seconds. Further off it is an echo. */
const MAX_OFFSET_S = 0.02;
/** The frequencies that tell the timing, in Hz: from `full` on they count less and less. */
const TIMING_HZ = { min: 60, full: 3000, max: 6000 } as const;
/** How far below the strongest frequency others tell nothing about the timing, as power. */
const TIMING_RANGE = 1e-7;
/** How much less the largest offset is believed than none: many offsets fit a steady note. */
const FAR_OFF = 0.3;
/** How well the signals have to fit, of 1; and how well if either of them has hardly any highs. */
const MIN_FIT = 0.2;
const MIN_FIT_DARK = 0.9;
/** What the highs are, in Hz, and how much there has to be of them, of the power of the signal. */
const HIGHS_HZ = [1500, 3000] as const;
const HIGHS = 3e-5;
/**
 * How well they may fit the other way up, of how well they do this way. Strong distortion of a dark
 * sound can look flipped, so that takes more to be believed.
 */
const OTHER_WAY = { upright: 0.85, flipped: 0.58 } as const;

export interface Offset {
  /** How much later A is than B, in seconds; less than 0 if it is earlier. */
  seconds: number;
  /** Whether A goes down where B goes up. */
  flipped: boolean;
}

/** The power of a signal by frequency. */
class Tone {
  /** At each frequency. */
  readonly power: Float64Array;
  /** Of all frequencies below each. */
  private readonly below: Float64Array;

  constructor(
    private readonly bins: number,
    private readonly binHz: number,
  ) {
    this.power = new Float64Array(bins);
    this.below = new Float64Array(bins + 1);
  }

  add(): void {
    for (let k = 0; k < this.bins; k++) {
      this.below[k + 1] = (this.below[k] ?? 0) + (this.power[k] ?? 0);
    }
  }

  get total(): number {
    return this.below[this.bins] ?? 0;
  }

  /** The level around a frequency, in dB: a sine wave at full scale has 0. */
  level(hz: number): number {
    const half = 2 ** (BAND_OCTAVES / 2);
    return Math.max(FLOOR_DB, toDb(this.between(hz / half, hz * half)));
  }

  /** The power between two frequencies. */
  between(from: number, to: number): number {
    return this.belowHz(to) - this.belowHz(from);
  }

  private belowHz(hz: number): number {
    // Each frequency stands for all that are nearer to it than to the next one.
    const at = Math.min(this.bins, Math.max(0, hz / this.binHz + 0.5));
    const k = Math.floor(at);
    const a = this.below[k] ?? 0;
    return a + (at - k) * ((this.below[k + 1] ?? a) - a);
  }
}

export class CompareAnalysis {
  readonly a: Tone;
  readonly b: Tone;
  /** How A lies in time against B; null if that cannot be told. */
  offset: Offset | null = null;
  /** The signal that is missing. */
  silent: 'A' | 'B' | null = null;
  /** What both have in common at each frequency, real and imaginary. */
  private readonly crossRe: Float64Array;
  private readonly crossIm: Float64Array;
  private readonly fft: Fft;
  private readonly window: Float64Array;
  /** Makes the sum of the powers of a sine wave at full scale 1. */
  private readonly scale: number;
  private readonly binHz: number;
  /** The last samples: A and B on the left, then on the right. */
  private readonly rings: readonly Float32Array[];
  private pos = 0;
  /** Samples until the next look at them. */
  private wait: number;
  /** How often they were looked at, while there was a signal. */
  private looks = 0;
  /** This look, to be averaged. */
  private readonly now: { a: Float64Array; b: Float64Array; re: Float64Array; im: Float64Array };

  constructor(private readonly sampleRate: number) {
    let size = 1024;
    while (sampleRate / size > RESOLUTION_HZ) size *= 2;
    this.fft = new Fft(size);
    this.window = Float64Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
    );
    // As in the spectrum. The window spreads a sine wave over 1.5 times its power.
    this.scale = (4 / size) ** 2 / 1.5;
    this.binHz = sampleRate / size;
    this.rings = Array.from({ length: 4 }, () => new Float32Array(size));
    this.wait = size / 2;
    const bins = size / 2;
    const array = () => new Float64Array(bins);
    this.a = new Tone(bins, this.binHz);
    this.b = new Tone(bins, this.binHz);
    this.crossRe = array();
    this.crossIm = array();
    this.now = { a: array(), b: array(), re: array(), im: array() };
  }

  /** Takes in A, mono or stereo, and then B. */
  hear(channels: readonly Float32Array[]): void {
    const sides = channels.length / 2;
    // A and B, side by side.
    const sources = [0, sides, 1, sides + 1].slice(0, 2 * sides).map((c) => channels[c]);
    const frames = channels[0]?.length ?? 0;
    for (let i = 0; i < frames; i++) {
      for (let r = 0; r < this.rings.length; r++) {
        const ring = this.rings[r];
        if (ring) ring[this.pos] = finite(sources[r]?.[i]);
      }
      this.pos = (this.pos + 1) % this.fft.size;
      if (--this.wait > 0) continue;
      this.wait = this.fft.size / 2;
      this.look(sides);
    }
  }

  /** How much louder A is than B, in dB; null if there is nothing to compare. */
  get level(): number | null {
    return this.looks > 0 && this.silent === null ? toDb(this.a.total / this.b.total) : null;
  }

  private look(sides: number): void {
    const { now, a, b, crossRe, crossIm } = this;
    for (const array of Object.values(now)) array.fill(0);
    for (let side = 0; side < sides; side++) this.transform(side, this.scale / sides);
    const [powerA, powerB] = [strongest(now.a), strongest(now.b)];
    // In a pause, what was there last stays.
    if (Math.max(powerA, powerB) < QUIET) return;
    if (powerA < MISSING && powerB > THERE) this.silent = 'A';
    else if (powerB < MISSING && powerA > THERE) this.silent = 'B';
    else if (Math.min(powerA, powerB) >= MISSING) this.silent = null;
    this.looks++;
    const seconds = this.fft.size / 2 / this.sampleRate;
    const blend = Math.max(1 - Math.exp(-seconds / AVERAGE_S), 1 / this.looks);
    const average = (to: Float64Array, from: Float64Array) => {
      for (let k = 0; k < to.length; k++)
        to[k] = (to[k] ?? 0) + blend * ((from[k] ?? 0) - (to[k] ?? 0));
    };
    average(a.power, now.a);
    average(b.power, now.b);
    average(crossRe, now.re);
    average(crossIm, now.im);
    a.add();
    b.add();
    this.offset = this.findOffset();
  }

  /** Adds the frequencies of A and B on one side to `now`. */
  private transform(side: number, scale: number): void {
    const { fft, window, pos, now } = this;
    const { size, re, im } = fft;
    const [a, b] = [this.rings[2 * side], this.rings[2 * side + 1]];
    for (let i = 0; i < size; i++) {
      const at = (pos + i) % size;
      re[i] = (a?.[at] ?? 0) * (window[i] ?? 0);
      im[i] = (b?.[at] ?? 0) * (window[i] ?? 0);
    }
    fft.run();
    for (let k = 1; k < size / 2; k++) {
      // Both were transformed in one go: A is the even part of the result, B the odd one.
      const [xr, xi, yr, yi] = [re[k] ?? 0, im[k] ?? 0, re[size - k] ?? 0, im[size - k] ?? 0];
      const [ar, ai] = [(xr + yr) / 2, (xi - yi) / 2];
      const [br, bi] = [(xi + yi) / 2, (yr - xr) / 2];
      now.a[k] = (now.a[k] ?? 0) + scale * (ar * ar + ai * ai);
      now.b[k] = (now.b[k] ?? 0) + scale * (br * br + bi * bi);
      now.re[k] = (now.re[k] ?? 0) + scale * (ar * br + ai * bi);
      now.im[k] = (now.im[k] ?? 0) + scale * (ai * br - ar * bi);
    }
  }

  /**
   * Finds the offset at which A and B fit best. Each frequency counts by how well its phase agrees
   * over time, not by how strong it is, so the tone of either hardly matters.
   */
  private findOffset(): Offset | null {
    const { a, b, crossRe, crossIm, fft, binHz } = this;
    const { size, re, im } = fft;
    const least = ({ power }: Tone) => Math.max(1e-16, strongest(power) * TIMING_RANGE);
    const [leastA, leastB] = [least(a), least(b)];
    re.fill(0);
    im.fill(0);
    let weights = 0;
    const last = Math.min(a.power.length - 1, Math.floor(TIMING_HZ.max / binHz));
    for (let k = Math.ceil(TIMING_HZ.min / binHz); k <= last; k++) {
      const [pa, pb] = [a.power[k] ?? 0, b.power[k] ?? 0];
      if (pa < leastA || pb < leastB) continue;
      const over = (k * binHz - TIMING_HZ.full) / (TIMING_HZ.max - TIMING_HZ.full);
      const weight = over > 0 ? Math.cos((over * Math.PI) / 2) ** 2 : 1;
      const root = Math.sqrt(pa * pb);
      re[k] = (weight * (crossRe[k] ?? 0)) / root;
      im[k] = (-weight * (crossIm[k] ?? 0)) / root;
      weights += weight;
    }
    if (weights === 0) return null;
    fft.run();

    // The best fits as they are (positive), and with one of them upside down (negative).
    const furthest = Math.round(MAX_OFFSET_S * this.sampleRate);
    const best = { up: { fit: 0, at: 0 }, down: { fit: 0, at: 0 } };
    for (let at = -furthest; at <= furthest; at++) {
      const value = (re[(at + size) % size] ?? 0) / weights;
      const fit = Math.abs(value) * (1 - (FAR_OFF * Math.abs(at)) / furthest);
      const way = value > 0 ? 'up' : 'down';
      if (fit > best[way].fit) best[way] = { fit, at };
    }
    const flipped = best.down.fit > best.up.fit;
    const [is, other] = flipped ? [best.down, best.up] : [best.up, best.down];
    const most = is.fit * (flipped ? OTHER_WAY.flipped : OTHER_WAY.upright);
    const isDark = [a, b].some((t) => t.between(...HIGHS_HZ) < HIGHS * t.total);
    if (is.fit < (isDark ? MIN_FIT_DARK : MIN_FIT) || other.fit > most) return null;
    return { seconds: is.at / this.sampleRate, flipped };
  }
}

function toDb(power: number): number {
  return 10 * Math.log10(power);
}

function strongest(power: Float64Array): number {
  return power.reduce((x, y) => Math.max(x, y), 0);
}
