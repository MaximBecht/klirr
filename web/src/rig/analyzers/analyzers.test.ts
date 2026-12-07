import { describe, expect, it } from 'vitest';
import { HISTORY_S, LevelAnalysis, STEPS } from './level';
import { FLOOR_DB, levelBetween, SpectrumAnalysis } from './spectrum';
import { StereoAnalysis } from './stereo';

const SR = 48000;
const db = (linear: number) => 20 * Math.log10(linear);

/** Sine waves, as [frequency, amplitude]. Each turns a pointer round, far faster than `Math.sin`. */
function sines(seconds: number, waves: [hz: number, amplitude: number][], sr = SR): Float32Array {
  const out = new Float64Array(seconds * sr);
  for (const [hz, amplitude] of waves) {
    const step = (2 * Math.PI * hz) / sr;
    const [cos, sin] = [Math.cos(step), Math.sin(step)];
    let x = amplitude;
    let y = 0;
    for (let i = 0; i < out.length; i++) {
      out[i] = (out[i] ?? 0) + y;
      const next = x * cos - y * sin;
      y = x * sin + y * cos;
      x = next;
    }
  }
  return Float32Array.from(out);
}

/** Feeds samples in pieces, as they come from the engine. */
function feed(
  to: { hear: (channels: Float32Array[]) => void },
  channels: Float32Array[],
  after: () => void = () => undefined,
): void {
  for (let at = 0; at < (channels[0]?.length ?? 0); at += 1600) {
    to.hear(channels.map((c) => c.subarray(at, at + 1600)));
    after();
  }
}

describe('level', () => {
  it('shows the peak and the average of a sine wave', () => {
    const a = new LevelAnalysis(SR);
    feed(a, [sines(3, [[200, 0.5]])]);
    expect(db(a.peak)).toBeCloseTo(-6.02, 1);
    expect(db(a.average)).toBeCloseTo(-9.03, 1);
    expect(a.bars.map(db)[0]).toBeCloseTo(-6.02, 1);
  });

  it('goes back ten seconds', () => {
    const a = new LevelAnalysis(SR);
    feed(a, [sines(1, [[200, 0.9]])]);
    expect(a.history).toHaveLength(STEPS / HISTORY_S);
    feed(a, [sines(8, [[200, 0.1]])]);
    expect(db(a.peak)).toBeCloseTo(db(0.9), 1);
    feed(a, [sines(3, [[200, 0.1]])]);
    expect(a.history).toHaveLength(STEPS);
    expect(db(a.peak)).toBeCloseTo(db(0.1), 1);
  });

  it('shows each side of a stereo signal', () => {
    const a = new LevelAnalysis(SR);
    feed(a, [sines(1, [[200, 0.5]]), new Float32Array(SR)]);
    expect(a.bars[0]).toBeCloseTo(0.5, 2);
    expect(a.bars[1]).toBe(0);
    expect(a.peak).toBeCloseTo(0.5, 2);
  });

  it('takes no harm from broken samples', () => {
    const a = new LevelAnalysis(SR);
    a.hear([Float32Array.of(NaN, Infinity, 0.5)]);
    expect(a.peak).toBe(0.5);
    expect(a.average).toBeGreaterThan(0);
  });
});

describe('spectrum', () => {
  const analysed = (channels: Float32Array[], sr = SR) => {
    const a = new SpectrumAnalysis(sr);
    feed(a, channels, () => {
      a.update();
    });
    return a;
  };

  it('finds a sine wave and its level, at any sample rate', () => {
    for (const sr of [44100, 48000, 96000, 192000]) {
      const top = analysed([sines(1, [[196, 0.1]], sr)], sr).strongest(30, -80);
      expect(top?.hz).toBeGreaterThan(195);
      expect(top?.hz).toBeLessThan(197);
      // Up to 1.4 dB less, if it lies between two of the frequencies that are told apart.
      expect(top?.db).toBeGreaterThan(-21.6);
      expect(top?.db).toBeLessThan(-19.9);
    }
  });

  it('tells two notes from each other', () => {
    const a = analysed([
      sines(1, [
        [110, 0.2],
        [1000, 0.02],
      ]),
    ]);
    const at = (hz: number) => levelBetween(a.curve, a.binHz, hz * 0.99, hz * 1.01);
    expect(at(110)).toBeGreaterThan(-16);
    expect(at(1000)).toBeGreaterThan(-36);
    expect(at(1000)).toBeLessThan(-33);
    expect(at(400)).toBeLessThan(-90);
  });

  it('shows what cancels out in mono', () => {
    const left = sines(1, [[440, 0.1]]);
    const opposite = analysed([left, left.map((v) => -v)]).strongest(30, -80);
    const same = analysed([left, left]).strongest(30, -80);
    const mono = analysed([left]).strongest(30, -80);
    expect(opposite?.db).toBeCloseTo(mono?.db ?? 0, 1);
    expect(same?.db).toBeCloseTo(mono?.db ?? 0, 1);
  });

  it('has nothing to show for silence', () => {
    const a = analysed([new Float32Array(SR)]);
    expect(a.strongest(30, -80)).toBeNull();
    expect(a.hum).toBeNull();
    expect(Math.max(...a.curve)).toBe(FLOOR_DB);
  });

  it('holds the peaks after the sound is gone', () => {
    const a = analysed([sines(1, [[440, 0.1]])]);
    feed(a, [new Float32Array(2 * SR)], () => {
      a.update();
    });
    const at = (curve: Float32Array) => levelBetween(curve, a.binHz, 430, 450);
    expect(at(a.held)).toBeGreaterThan(-35);
    expect(at(a.curve)).toBeLessThan(-60);
  });

  it('notices mains hum, also below a note', () => {
    for (const mains of [50, 60] as const) {
      const hum = [1, 2, 3, 5].map((k): [number, number] => [k * mains, 0.003 / k]);
      expect(analysed([sines(3, hum)]).hum, String(mains)).toBe(mains);
      const note = [1, 2, 3, 4].map((k): [number, number] => [k * 196, 0.1 / k]);
      expect(analysed([sines(3, [...hum, ...note])]).hum, String(mains)).toBe(mains);
    }
  });

  const harmonics = (hz: number) =>
    Array.from({ length: 12 }, (_, k): [number, number] => [hz * (k + 1), 0.05 / (k + 1)]);
  /** Every note from a low B to the open high E, as its number in MIDI. */
  const notes = Array.from({ length: 30 }, (_, i) => 35 + i);
  const pitch = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

  it('takes no note for hum', () => {
    for (const midi of notes) {
      const note = harmonics(pitch(midi));
      expect(analysed([sines(2, note)]).hum, `note ${midi}`).toBeNull();
    }
  });

  it('takes no chord for hum', () => {
    for (const midi of notes) {
      // With the fifth above it.
      const chord = [...harmonics(pitch(midi)), ...harmonics(pitch(midi + 7))];
      expect(analysed([sines(2, chord)]).hum, `chord ${midi}`).toBeNull();
    }
  });
});

describe('stereo', () => {
  const reading = (...channels: Float32Array[]) => {
    const a = new StereoAnalysis(SR);
    feed(a, channels);
    return a.reading;
  };
  const tone = sines(3, [[220, 0.2]]);
  const scaled = (by: number) => tone.map((v) => v * by);

  it('tells the same on both sides from what cancels out', () => {
    for (const same of [reading(tone, tone), reading(tone)]) {
      expect(same?.likeness).toBeCloseTo(1, 5);
      expect(same?.balance).toBeCloseTo(0, 5);
      expect(same?.mono).toBeCloseTo(0, 5);
    }
    const opposite = reading(tone, scaled(-1));
    expect(opposite?.likeness).toBeCloseTo(-1, 5);
    expect(opposite?.mono).toBeLessThan(-60);
    const different = reading(tone, sines(3, [[311, 0.2]]));
    expect(different?.likeness).toBeCloseTo(0, 1);
    expect(different?.mono).toBeCloseTo(-3, 0);
  });

  it('finds the louder side', () => {
    expect(reading(tone, scaled(0.5))?.balance).toBeCloseTo(-6.02, 1);
    expect(reading(scaled(0.1), tone)?.balance).toBeCloseTo(20, 1);
    const left = reading(tone, scaled(0));
    expect(left?.balance).toBe(-Infinity);
    expect(left?.likeness).toBe(0);
    expect(left?.mono).toBeCloseTo(-3.01, 1);
  });

  it('has nothing to say about silence', () => {
    expect(reading(new Float32Array(SR), new Float32Array(SR))).toBeNull();
    expect(reading(tone.map((v) => v * 1e-5))).toBeNull();
  });

  it('keeps the last of the signal for the picture, at any sample rate', () => {
    for (const sr of [44100, 48000, 96000, 192000]) {
      const a = new StereoAnalysis(sr);
      feed(a, [new Float32Array(sr).fill(0.5), new Float32Array(sr).fill(-0.25)]);
      expect(a.trace.map((t) => t.every((v) => v === t[0]))).toEqual([true, true]);
      expect(a.trace.map((t) => t[0])).toEqual([0.5, -0.25]);
      expect(a.trace[0].length).toBeLessThan(2500);
      expect(a.peak).toBeCloseTo(0.5, 1);
    }
  });

  it('takes no harm from broken samples', () => {
    const a = new StereoAnalysis(SR);
    a.hear([Float32Array.of(NaN, 0.5), Float32Array.of(0.5, Infinity)]);
    feed(a, [tone, tone]);
    expect(a.reading?.likeness).toBeGreaterThan(0.99);
  });
});
