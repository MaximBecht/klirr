// What the Level analyzer shows: how loud the signal is now, and was lately.

/** How far back the graph goes, in seconds. */
export const HISTORY_S = 10;
/** The steps it goes back in. */
export const STEPS = 160;

/** How fast the bars fall, in dB per second, as on the amp's own meters. */
const FALL_DB_PER_S = 30;
/** What the average is taken over: about as long as on a VU meter, in seconds. */
const AVERAGE_S = 0.3;

export interface LevelStep {
  /** The highest sample, linear. */
  peak: number;
  /** The average (RMS) at its end, linear. */
  average: number;
}

export class LevelAnalysis {
  /** The last `STEPS` steps, oldest first. The one that is not over yet is not among them. */
  readonly history: LevelStep[] = [];
  /** The level of each channel now, linear; it falls off slowly, to be readable. */
  bars: number[] = [];
  private power = 0;
  private stepPeak = 0;
  private stepFrames = 0;
  private readonly framesPerStep: number;
  private readonly smoothing: number;

  constructor(private readonly sampleRate: number) {
    this.framesPerStep = (sampleRate * HISTORY_S) / STEPS;
    this.smoothing = 1 - Math.exp(-1 / (AVERAGE_S * sampleRate));
  }

  /** The average level now (RMS), of both sides, linear. */
  get average(): number {
    return Math.sqrt(this.power);
  }

  /** The highest sample of the last `HISTORY_S` seconds, linear. */
  get peak(): number {
    return this.history.reduce((max, s) => Math.max(max, s.peak), this.stepPeak);
  }

  hear(channels: readonly Float32Array[]): void {
    const frames = channels[0]?.length ?? 0;
    const fall = 10 ** ((-FALL_DB_PER_S * frames) / this.sampleRate / 20);
    this.bars = channels.map((samples, c) => {
      const peak = samples.reduce((max, v) => Math.max(max, Math.abs(finite(v))), 0);
      return Math.max(peak, (this.bars[c] ?? 0) * fall);
    });
    for (let i = 0; i < frames; i++) {
      let power = 0;
      for (const samples of channels) {
        const v = finite(samples[i]);
        power += v * v;
        this.stepPeak = Math.max(this.stepPeak, Math.abs(v));
      }
      this.power += this.smoothing * (power / channels.length - this.power);
      if (++this.stepFrames >= this.framesPerStep) this.endStep();
    }
  }

  private endStep(): void {
    this.history.push({ peak: this.stepPeak, average: this.average });
    if (this.history.length > STEPS) this.history.shift();
    this.stepPeak = 0;
    this.stepFrames -= this.framesPerStep;
  }
}

function finite(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) ? v : 0;
}
