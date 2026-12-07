// What the Stereo analyzer shows: how the left and the right side differ.

import { finite } from './samples';

/** What the readings are averaged over, in seconds. */
const AVERAGE_S = 0.4;
/** Nothing quieter is read, as power: -80 dB. */
const QUIET = 1e-8;
/** How much of the signal the picture shows, in seconds, and how many points of it in a second. */
const TRACE_S = 0.04;
const TRACE_RATE = 48_000;
/** How fast the picture grows when the signal gets quieter, in dB per second. */
const FALL_DB_PER_S = 20;
/** It does not grow any more for signals below this (-60 dB). */
const SMALLEST = 1e-3;

export interface StereoReading {
  /** How much louder the right side is, in dB; less than 0 if it is the left. */
  balance: number;
  /**
   * How alike both sides are: 1 if they are the same, 0 if they have nothing in common or one is
   * silent, -1 if they are opposites, which cancel each other out in mono.
   */
  likeness: number;
  /** How much is lost in mono, where each side is at half: 0 dB if both are the same, or less. */
  mono: number;
}

export class StereoAnalysis {
  /** Whether there is but one side. */
  mono = false;
  /** The highest sample lately, linear: the size of the picture. */
  peak = SMALLEST;
  /** The last samples, left and right, not in order. */
  readonly trace: readonly [Float32Array, Float32Array];
  /** The average power of either side, and of what they have in common. */
  private left = 0;
  private right = 0;
  private common = 0;
  private pos = 0;
  /** Samples until the next one that goes into the picture. */
  private skip = 0;
  private readonly stride: number;
  private readonly smoothing: number;

  constructor(private readonly sampleRate: number) {
    this.smoothing = 1 - Math.exp(-1 / (AVERAGE_S * sampleRate));
    this.stride = Math.max(1, Math.round(sampleRate / TRACE_RATE));
    const points = Math.round((TRACE_S * sampleRate) / this.stride);
    this.trace = [new Float32Array(points), new Float32Array(points)];
  }

  hear(channels: readonly Float32Array[]): void {
    const [left, right = left] = channels;
    if (!left || !right) return;
    this.mono = channels.length === 1;
    const { trace, smoothing } = this;
    const fall = 10 ** ((-FALL_DB_PER_S * left.length) / this.sampleRate / 20);
    this.peak = Math.max(SMALLEST, this.peak * fall);
    for (let i = 0; i < left.length; i++) {
      const l = finite(left[i]);
      const r = finite(right[i]);
      this.left += smoothing * (l * l - this.left);
      this.right += smoothing * (r * r - this.right);
      this.common += smoothing * (l * r - this.common);
      this.peak = Math.max(this.peak, Math.abs(l), Math.abs(r));
      if (this.skip-- > 0) continue;
      this.skip = this.stride - 1;
      trace[0][this.pos] = l;
      trace[1][this.pos] = r;
      this.pos = (this.pos + 1) % trace[0].length;
    }
  }

  /** What there is to say about the signal; null if it is silent. */
  get reading(): StereoReading | null {
    const { left, right, common } = this;
    const both = left + right;
    if (both / 2 < QUIET) return null;
    const likeness = Math.max(-1, Math.min(1, (2 * common) / both));
    return {
      balance: 10 * Math.log10(right / left),
      likeness,
      mono: 10 * Math.log10((1 + likeness) / 2),
    };
  }
}
