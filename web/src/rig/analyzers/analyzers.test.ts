import { describe, expect, it } from 'vitest';
import { HISTORY_S, LevelAnalysis, STEPS } from './level';
import { FLOOR_DB, levelBetween, SpectrumAnalysis } from './spectrum';

const SR = 48000;
const db = (linear: number) => 20 * Math.log10(linear);

/** Sine waves, as [frequency, amplitude]. */
function sines(seconds: number, waves: [hz: number, amplitude: number][], sr = SR): Float32Array {
  return Float32Array.from({ length: seconds * sr }, (_, i) =>
    waves.reduce((sum, [hz, a]) => sum + a * Math.sin((2 * Math.PI * hz * i) / sr), 0),
  );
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

  it('takes no note or chord for hum', () => {
    const harmonics = (hz: number) =>
      Array.from({ length: 12 }, (_, k): [number, number] => [hz * (k + 1), 0.05 / (k + 1)]);
    // Every note from a low B to the open high E, and each with the fifth above it.
    for (let midi = 35; midi <= 64; midi++) {
      const hz = 440 * 2 ** ((midi - 69) / 12);
      expect(analysed([sines(2, harmonics(hz))]).hum, `note ${midi}`).toBeNull();
      const fifth = hz * 2 ** (7 / 12);
      const chord = [...harmonics(hz), ...harmonics(fifth)];
      expect(analysed([sines(2, chord)]).hum, `chord ${midi}`).toBeNull();
    }
  });
});
