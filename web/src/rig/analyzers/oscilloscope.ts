// What the Oscilloscope shows: the shape of the wave, standing still.

import { finite } from './samples';

/** How much time the picture can show, in seconds: the first of these with enough waves in it. */
export const SPANS_S = [0.005, 0.01, 0.02, 0.04] as const;
const MIN_WAVES = 2;
/** What it shows as long as the length of a wave is not known. */
const DEFAULT_SPAN_S = 0.02;
/** How long another one has to fit better until the picture changes to it, in seconds. */
const SETTLE_S = 0.2;
/** The lengths a wave can have, in seconds: from 1500 Hz to 60 Hz. */
const WAVE_S = { min: 1 / 1500, max: 1 / 60 } as const;
/** How much of the signal is searched for the length of a wave, and at about what rate. */
const SEARCH_S = 0.04;
const SEARCH_RATE = 8000;
/** How alike one wave and the next have to be, of 1. */
const ALIKE = 0.8;
/** How fast the picture grows when the signal gets quieter, in dB per second. */
const FALL_DB_PER_S = 12;
/** It does not grow any more for signals below this (-60 dB). */
const SMALLEST = 1e-3;

export class OscilloscopeAnalysis {
  /** The piece of the signal to show, channel by channel. */
  trace: readonly Float32Array[] = [];
  /** How long it is, in seconds. */
  span: number = DEFAULT_SPAN_S;
  /** The highest sample lately, linear; it falls off slowly. */
  peak = 0;
  /** The last samples, left and right. */
  private readonly ring: readonly [Float32Array, Float32Array];
  private pos = 0;
  private channels = 1;
  /** Samples since the last `update`. */
  private fresh = 0;
  /** What was shown last, to find the same place again. */
  private shown: Float32Array | null = null;
  /** Another span that fits better, and for how long it has, in seconds. */
  private next: { span: number; seconds: number } | null = null;

  constructor(private readonly sampleRate: number) {
    // The longest piece, and a wave more to find its beginning in.
    const size = Math.ceil((Math.max(...SPANS_S) + WAVE_S.max) * sampleRate) + 2;
    this.ring = [new Float32Array(size), new Float32Array(size)];
  }

  /** What the highest place of the picture stands for, linear. */
  get top(): number {
    return Math.max(SMALLEST, this.peak);
  }

  hear(channels: readonly Float32Array[]): void {
    const [left, right] = channels;
    if (!left) return;
    this.channels = right ? 2 : 1;
    this.peak *= 10 ** ((-FALL_DB_PER_S * left.length) / this.sampleRate / 20);
    for (let i = 0; i < left.length; i++) {
      const l = finite(left[i]);
      const r = finite(right?.[i]);
      this.ring[0][this.pos] = l;
      this.ring[1][this.pos] = r;
      this.peak = Math.max(this.peak, Math.abs(l), Math.abs(r));
      this.pos = (this.pos + 1) % this.ring[0].length;
    }
    this.fresh += left.length;
  }

  /** Brings the picture up to date with what was heard. */
  update(): void {
    if (this.fresh === 0) return;
    const seconds = this.fresh / this.sampleRate;
    this.fresh = 0;
    const sides = this.ring.slice(0, this.channels).map((ring) => this.inOrder(ring));
    const power = (x: Float32Array) => x.reduce((sum, v) => sum + v * v, 0);
    // The louder side says where it begins.
    const [first, second] = sides;
    if (!first) return;
    const lead = second && power(second) > power(first) ? second : first;
    this.chooseSpan(lead, seconds);
    const length = Math.round(this.span * this.sampleRate);
    const start = this.findStart(lead, length);
    this.trace = sides.map((x) => x.slice(start, start + length));
    this.shown = lead.slice(start, start + length);
  }

  private inOrder(ring: Float32Array): Float32Array {
    const out = new Float32Array(ring.length);
    out.set(ring.subarray(this.pos));
    out.set(ring.subarray(0, this.pos), ring.length - this.pos);
    return out;
  }

  private chooseSpan(x: Float32Array, seconds: number): void {
    const wave = waveLength(x, this.sampleRate);
    const best = wave === null ? null : SPANS_S.find((s) => s >= MIN_WAVES * wave);
    if (best === null || best === undefined || best === this.span) {
      this.next = null;
      return;
    }
    const lasting = this.next?.span === best ? this.next.seconds : 0;
    this.next = { span: best, seconds: lasting + seconds };
    if (this.next.seconds < SETTLE_S) return;
    this.span = best;
    this.next = null;
    this.shown = null;
  }

  /**
   * Where a piece of `length` samples begins, so that the picture stands still: where the wave
   * comes up through the middle, and of those places the one that looks most like the last picture.
   */
  private findStart(x: Float32Array, length: number): number {
    const last = x.length - length;
    const { shown } = this;
    const step = Math.max(1, length >> 8);
    const score = (start: number) => {
      let sum = 0;
      // The first time, the steepest place.
      const to = shown ? length : length >> 5;
      for (let j = 0; j < to; j += step) sum += (shown?.[j] ?? 1) * (x[start + j] ?? 0);
      return sum;
    };
    let best = { start: last, score: -Infinity };
    for (let start = last; start > 0 && start >= last - WAVE_S.max * this.sampleRate; start--) {
      if (!((x[start - 1] ?? 0) < 0 && (x[start] ?? 0) >= 0)) continue;
      const s = score(start);
      if (s > best.score) best = { start, score: s };
    }
    return best.start;
  }
}

/** How long one wave is at the end of a signal, in seconds; null if it does not repeat. */
export function waveLength(signal: Float32Array, sampleRate: number): number | null {
  const step = Math.max(1, Math.floor(sampleRate / SEARCH_RATE));
  const rate = sampleRate / step;
  const size = Math.min(Math.floor(signal.length / step), Math.round(SEARCH_S * rate));
  const from = signal.length - size * step;
  const x = Float64Array.from({ length: size }, (_, i) => {
    let sum = 0;
    for (let j = 0; j < step; j++) sum += signal[from + i * step + j] ?? 0;
    return sum;
  });
  // How alike the signal is to itself a while later, from -1 to 1.
  const likeness = (lag: number) => {
    let common = 0;
    let power = 0;
    for (let i = 0; i + lag < size; i++) {
      const [a, b] = [x[i] ?? 0, x[i + lag] ?? 0];
      common += a * b;
      power += a * a + b * b;
    }
    return power > 0 ? (2 * common) / power : 0;
  };
  const lags = Array.from({ length: Math.ceil(WAVE_S.max * rate) + 1 }, (_, lag) => likeness(lag));
  // At first it is like itself because it has hardly changed: that does not count.
  const changed = lags.findIndex((v) => v < 0);
  if (changed < 0) return null;
  const start = Math.max(changed, Math.floor(WAVE_S.min * rate));
  const best = Math.max(...lags.slice(start));
  if (best < ALIKE) return null;
  // A wave is like the next, but also like the one after that.
  const isPeak = (lag: number) =>
    (lags[lag] ?? 0) >= 0.9 * best &&
    (lags[lag] ?? 0) >= (lags[lag - 1] ?? 0) &&
    (lags[lag] ?? 0) >= (lags[lag + 1] ?? -1);
  const lag = lags.findIndex((_, i) => i >= start && isPeak(i));
  return lag < 0 ? null : lag / rate;
}
