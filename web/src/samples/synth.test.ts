import { describe, expect, it } from 'vitest';
import {
  ARPEGGIO,
  BLUES,
  HEAVY,
  NORDLICHT_CLEAN,
  NORDLICHT_LEAD,
  NORDLICHT_RHYTHM,
  NORDLICHT_SECOND,
} from './riffs';
import { render, type Note, type Riff } from './synth';

const peak = (x: Float32Array) => x.reduce((p, v) => Math.max(p, Math.abs(v)), 0);

/** The pitch in Hz of a stretch that is about `near` Hz: where the wave is most like itself. */
function pitch(x: Float32Array, from: number, near: number, rate: number): number {
  const likeness = (lag: number) => {
    let sum = 0;
    for (let i = from; i < from + 6000; i++) sum += (x[i] ?? 0) * (x[i + lag] ?? 0);
    return sum;
  };
  const middle = rate / near;
  let best = Math.floor(middle * 0.95);
  for (let lag = best; lag <= middle * 1.05; lag++) {
    if (likeness(lag) > likeness(best)) best = lag;
  }
  const [a, b, c] = [likeness(best - 1), likeness(best), likeness(best + 1)];
  return rate / (best + (a - c) / (2 * (a - 2 * b + c)));
}

const cents = (hz: number, of: number) => 1200 * Math.log2(hz / of);

describe('the riffs', () => {
  it.each([
    ['arpeggio', ARPEGGIO],
    ['blues', BLUES],
    ['heavy', HEAVY],
  ])(
    '%s: whole bars at the level of a guitar, with no gap or click where it starts over',
    (...a) => {
      const [, riff] = a;
      const { samples, channels, sampleRate } = render(riff);
      expect(channels).toBe(1);
      expect(riff.beats % 4).toBe(0);
      expect(samples.length / sampleRate).toBeCloseTo((riff.beats * 60) / riff.tempo, 3);
      expect(samples.every(Number.isFinite)).toBe(true);
      expect(peak(samples)).toBeCloseTo(0.5, 5);
      // Every beat has something in it.
      const beat = (60 / riff.tempo) * sampleRate;
      for (let b = 0; b < riff.beats; b++) {
        const part = samples.subarray(Math.round(b * beat), Math.round((b + 1) * beat));
        expect(peak(part), `beat ${String(b)}`).toBeGreaterThan(0.05);
      }
      let step = 0;
      samples.forEach((x, i) => {
        if (i > 0) step = Math.max(step, Math.abs(x - (samples[i - 1] ?? 0)));
      });
      expect(Math.abs((samples[0] ?? 0) - (samples.at(-1) ?? 0))).toBeLessThan(step / 2);
    },
  );

  it.each([
    ['lead', NORDLICHT_LEAD],
    ['second voice', NORDLICHT_SECOND],
    ['rhythm', NORDLICHT_RHYTHM],
    ['clean', NORDLICHT_CLEAN],
  ])('Nordlicht, %s: eight bars, like the other parts, that loop', (_, riff) => {
    const { samples } = render(riff);
    expect(samples).toHaveLength(16 * 48000);
    expect(samples.every(Number.isFinite)).toBe(true);
    expect(peak(samples)).toBeCloseTo(0.5, 5);
    for (const { at, length } of riff.notes) expect(at + length).toBeLessThanOrEqual(riff.beats);
    // No gap: something sounds in every beat (half a second), if only the end of a long note.
    for (let i = 0; i < samples.length; i += 24000) {
      expect(peak(samples.subarray(i, i + 24000)), `at ${String(i)}`).toBeGreaterThan(0.02);
    }
  });

  it('go together: the two leads move as one, in thirds, fourths and sixths', () => {
    const OPEN = [64, 59, 55, 50, 45, 40];
    const pitchOf = (n: Note) => (OPEN[n.string - 1] ?? 0) + n.fret + (n.bend ?? 0);
    const [lead, second] = [NORDLICHT_LEAD.notes, NORDLICHT_SECOND.notes];
    expect(second.map((n) => n.at)).toEqual(lead.map((n) => n.at));
    lead.forEach((n, i) => {
      const below = second[i];
      expect([3, 4, 5, 8, 9]).toContain(pitchOf(n) - (below ? pitchOf(below) : 0));
    });
  });

  it('sound the same every time', () => {
    expect(render(HEAVY).samples).toEqual(render(HEAVY).samples);
  });
});

describe('the guitar', () => {
  const single = (string: number, fret: number, more = {}): Riff => ({
    tempo: 60,
    beats: 4,
    notes: [{ string, fret, at: 0, length: 2, ...more }],
  });

  it('is in tune', () => {
    for (const [string, fret, hz] of [
      [6, 0, 82.41],
      [5, 3, 130.81],
      [3, 7, 293.66],
      [1, 5, 440],
    ] as const) {
      const { samples, sampleRate } = render(single(string, fret));
      expect(Math.abs(cents(pitch(samples, 6000, hz, sampleRate), hz))).toBeLessThan(5);
    }
  });

  it('bends, and stops what is let go or damped', () => {
    const bent = render(single(3, 7, { bend: 2 }));
    const e4 = 329.63;
    expect(Math.abs(cents(pitch(bent.samples, 24000, e4, 48000), e4))).toBeLessThan(10);
    const at = (x: Float32Array, second: number) => peak(x.subarray(second * 48000).slice(0, 4800));
    const open = render(single(6, 0)).samples;
    expect(at(open, 1)).toBeGreaterThan(0.05);
    expect(at(open, 2.1)).toBeLessThan(0.001);
    expect(at(render(single(6, 0, { muted: true })).samples, 1)).toBeLessThan(0.01);
  });
});
