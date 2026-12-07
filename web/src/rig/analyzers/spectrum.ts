// What the Spectrum analyzer shows: how strong each frequency is in the signal.

import { Fft } from './fft';

/** The quietest a frequency can be, in dB. */
export const FLOOR_DB = -120;

/** How far apart the frequencies may be at most that are told from each other, in Hz. */
const RESOLUTION_HZ = 6;
/** How fast the curve falls, and the line that holds its peaks, in dB per second. */
const FALL_DB_PER_S = 40;
const HOLD_FALL_DB_PER_S = 5;
/** How long what the search for hum looks at is averaged over, in seconds. */
const HUM_AVERAGE_S = 1.5;
/** How long there has to be hum until it counts, in seconds. */
const HUM_S = 1;

/** The frequency of mains electricity: 50 Hz in most of the world, 60 Hz in the Americas. */
export type Mains = 50 | 60;

export class SpectrumAnalysis {
  /** Distance between two frequencies of `curve`, in Hz. */
  readonly binHz: number;
  /** The level of every frequency from 0 up, in dB: a sine wave at full scale has 0. */
  readonly curve: Float32Array;
  /** The highest of the last seconds. */
  readonly held: Float32Array;
  /** The average in dB, in which a short attack counts less than steady hum. */
  private readonly average: Float32Array;
  private readonly fft: Fft;
  private readonly window: Float64Array;
  /** Makes the power of a sine wave at full scale 1. */
  private readonly scale: number;
  /** The last samples, left and right. */
  private readonly ring: [Float32Array, Float32Array];
  private pos = 0;
  /** Samples since the last `update`. */
  private fresh = 0;
  private stereo = false;
  private humming: { mains: Mains; seconds: number } | null = null;

  constructor(private readonly sampleRate: number) {
    let size = 1024;
    while (sampleRate / size > RESOLUTION_HZ) size *= 2;
    this.fft = new Fft(size);
    this.window = Float64Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
    );
    // The window halves the sum, and half of that is at negative frequencies.
    this.scale = (4 / size) ** 2;
    this.ring = [new Float32Array(size), new Float32Array(size)];
    this.binHz = sampleRate / size;
    this.curve = new Float32Array(size / 2).fill(FLOOR_DB);
    this.held = this.curve.slice();
    this.average = this.curve.slice();
  }

  hear(channels: readonly Float32Array[]): void {
    const [left, right] = channels;
    if (!left) return;
    this.stereo = right !== undefined;
    for (let i = 0; i < left.length; i++) {
      const l = left[i] ?? 0;
      const r = right?.[i] ?? 0;
      this.ring[0][this.pos] = Number.isFinite(l) ? l : 0;
      this.ring[1][this.pos] = Number.isFinite(r) ? r : 0;
      this.pos = (this.pos + 1) % this.fft.size;
    }
    this.fresh += left.length;
  }

  /** Brings the curves up to date with what was heard. */
  update(): void {
    if (this.fresh === 0) return;
    const seconds = this.fresh / this.sampleRate;
    this.fresh = 0;
    const { fft, ring, window, pos } = this;
    const { size, re, im } = fft;
    // Both sides in one go. Their power adds up, so they cannot cancel each other.
    for (let i = 0; i < size; i++) {
      const at = (pos + i) % size;
      re[i] = (ring[0][at] ?? 0) * (window[i] ?? 0);
      im[i] = (ring[1][at] ?? 0) * (window[i] ?? 0);
    }
    fft.run();
    const powerAt = (k: number) => (re[k] ?? 0) ** 2 + (im[k] ?? 0) ** 2;
    const scale = this.scale / (this.stereo ? 4 : 2);
    const blend = 1 - Math.exp(-seconds / HUM_AVERAGE_S);
    for (let k = 1; k < size / 2; k++) {
      const now = toDb((powerAt(k) + powerAt(size - k)) * scale);
      const curve = Math.max(now, (this.curve[k] ?? 0) - FALL_DB_PER_S * seconds);
      this.curve[k] = curve;
      this.held[k] = Math.max(curve, (this.held[k] ?? 0) - HOLD_FALL_DB_PER_S * seconds);
      const before = this.average[k] ?? FLOOR_DB;
      this.average[k] = before + blend * (now - before);
    }
    const mains = findHum(this.average, this.binHz);
    const lasting = this.humming?.mains === mains ? this.humming.seconds : 0;
    this.humming = mains === null ? null : { mains, seconds: lasting + seconds };
  }

  /** The mains hum in the signal, if there is any. */
  get hum(): Mains | null {
    return this.humming && this.humming.seconds >= HUM_S ? this.humming.mains : null;
  }

  /** The strongest frequency from `min` Hz up; null if it is quieter than `floor` dB. */
  strongest(min: number, floor: number): { hz: number; db: number } | null {
    let best = Math.ceil(min / this.binHz);
    for (let k = best; k < this.curve.length; k++) {
      if ((this.curve[k] ?? FLOOR_DB) > (this.curve[best] ?? FLOOR_DB)) best = k;
    }
    const db = this.curve[best] ?? FLOOR_DB;
    return db < floor ? null : { hz: summit(this.curve, best) * this.binHz, db };
  }
}

/**
 * The level of a curve (`SpectrumAnalysis`) between two frequencies, in dB: the highest there,
 * or if they are too close for that, what is most likely in between.
 */
export function levelBetween(curve: Float32Array, binHz: number, from: number, to: number): number {
  const first = Math.ceil(from / binHz);
  const last = Math.floor(to / binHz);
  let max = -Infinity;
  for (let k = first; k <= last; k++) max = Math.max(max, curve[k] ?? FLOOR_DB);
  if (max > -Infinity) return max;
  const at = (from + to) / 2 / binHz;
  const below = Math.floor(at);
  const a = curve[below] ?? FLOOR_DB;
  return a + (at - below) * ((curve[below + 1] ?? FLOOR_DB) - a);
}

/** Multiples of the mains frequency that the search for hum looks at. */
const HUM_HARMONICS = 8;
/** How many of them have to be there. A chord may hit one or two. */
const HUM_FOUND = 3;
/** How far off they may be, in Hz. */
const HUM_OFF_HZ = 1.2;
/** How far they have to stand out from what is around them, and how loud they have to be, in dB. */
const HUM_OUT_DB = 12;
const HUM_MIN_DB = -100;

/** Looks for mains hum, which is at multiples of exactly 50 or 60 Hz. */
export function findHum(curve: Float32Array, binHz: number): Mains | null {
  const at = (k: number) => curve[k] ?? FLOOR_DB;
  const found = (mains: Mains) => {
    let count = 0;
    for (let h = 1; h <= HUM_HARMONICS; h++) {
      const hz = h * mains;
      const near = Math.round(hz / binHz);
      const top = [near - 1, near, near + 1].reduce((a, b) => (at(b) > at(a) ? b : a));
      const around = [-5, -4, -3, 3, 4, 5].map((d) => at(top + d)).sort((a, b) => a - b);
      const quiet = ((around[2] ?? 0) + (around[3] ?? 0)) / 2;
      const isPeak = at(top) >= at(top - 1) && at(top) >= at(top + 1);
      const standsOut = at(top) > Math.max(HUM_MIN_DB, quiet + HUM_OUT_DB);
      if (isPeak && standsOut && Math.abs(summit(curve, top) * binHz - hz) <= HUM_OFF_HZ) count++;
    }
    return count;
  };
  const [fifty, sixty] = [found(50), found(60)];
  if (Math.max(fifty, sixty) < HUM_FOUND) return null;
  return fifty >= sixty ? 50 : 60;
}

/** Where exactly the peak around `k` is: the top of a parabola through it and its neighbours. */
function summit(curve: Float32Array, k: number): number {
  const at = (i: number) => curve[i] ?? FLOOR_DB;
  const [a, b, c] = [at(k - 1), at(k), at(k + 1)];
  const bend = a - 2 * b + c;
  return bend < 0 ? k + Math.max(-0.5, Math.min(0.5, (a - c) / 2 / bend)) : k;
}

function toDb(power: number): number {
  return Math.max(FLOOR_DB, 10 * Math.log10(power));
}
