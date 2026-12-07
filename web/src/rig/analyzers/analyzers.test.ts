import { describe, expect, it } from 'vitest';
import { CompareAnalysis } from './compare';
import { HISTORY_S, LevelAnalysis, STEPS } from './level';
import { OscilloscopeAnalysis, waveLength } from './oscilloscope';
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

describe('compare', () => {
  /** Notes as a string plays them: noise that goes round a delay, which takes off its highs. */
  function plucks(...notes: number[]): Float32Array {
    let seed = 1;
    const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
    return Float32Array.from(
      notes.flatMap((hz) => {
        const string = Array.from({ length: Math.round(SR / hz) }, noise);
        return Array.from({ length: SR / 2 }, (_, i) => {
          const at = i % string.length;
          const v = string[at] ?? 0;
          string[at] = 0.498 * (v + (string[(at + 1) % string.length] ?? 0));
          return 0.2 * v;
        });
      }),
    );
  }
  const riff = plucks(110, 131, 147, 165, 110, 196);
  const later = (x: Float32Array, by: number) => x.map((_, i) => x[i - by] ?? 0);
  const compared = (...channels: Float32Array[]) => {
    const a = new CompareAnalysis(SR);
    feed(a, channels);
    return a;
  };

  it('finds no difference where there is none', () => {
    for (const c of [compared(riff, riff), compared(riff, riff, riff, riff)]) {
      expect(c.level).toBeCloseTo(0, 5);
      expect(c.offset).toEqual({ seconds: 0, flipped: false });
      expect(c.silent).toBeNull();
      expect(c.a.level(440)).toBe(c.b.level(440));
    }
  });

  it('finds the louder one', () => {
    const half = riff.map((v) => v / 2);
    expect(compared(riff, half).level).toBeCloseTo(6.02, 1);
    expect(compared(half, riff).level).toBeCloseTo(-6.02, 1);
    expect(compared(half, riff, riff, riff).level).toBeCloseTo(10 * Math.log10(1.25 / 2), 1);
  });

  it('finds a difference in tone', () => {
    const tones = (high: number) =>
      sines(2, [
        [200, 0.1],
        [2000, high],
      ]);
    const c = compared(tones(0.1), tones(0.01));
    expect(c.a.level(200)).toBeCloseTo(-20, 0);
    expect(c.a.level(2000)).toBeCloseTo(-20, 0);
    expect(c.b.level(200)).toBeCloseTo(-20, 0);
    expect(c.b.level(2000)).toBeCloseTo(-40, 0);
    expect(c.b.level(700)).toBeLessThan(-80);
  });

  it('finds an offset and flipped polarity, also after distortion', () => {
    const distorted = riff.map((v) => Math.tanh(20 * v));
    for (const x of [riff, distorted]) {
      for (const by of [0, 1, 24, 480]) {
        for (const flipped of [false, true]) {
          const a = later(
            x.map((v) => (flipped ? -v : v)),
            by,
          );
          const { offset } = compared(a, riff);
          expect(offset?.flipped).toBe(flipped);
          expect((offset?.seconds ?? NaN) * SR).toBeCloseTo(by, 5);
        }
      }
      expect((compared(x, later(riff, 96)).offset?.seconds ?? 0) * SR).toBeCloseTo(-96, 5);
    }
  });

  it('finds them in stereo, also on one side only', () => {
    const silence = new Float32Array(riff.length);
    const flipped = later(
      riff.map((v) => -v),
      48,
    );
    for (const a of [
      [flipped, flipped],
      [flipped, silence],
      [silence, flipped],
    ]) {
      expect(compared(...a, riff, riff).offset).toEqual({ seconds: 0.001, flipped: true });
    }
  });

  it('does not guess', () => {
    // A flipped sine wave is the same as one that is late, unless one hears it start.
    const sine = sines(2, [[440, 0.1]]).map((v, i) => v * Math.min(1, i / SR) ** 2);
    expect(compared(sine, later(sine, 30)).offset).toBeNull();
    // Without highs, a distorted note could be either.
    const dark = sines(
      2,
      [1, 0.6, 0.4, 0.25, 0.15, 0.1].map((v, k): [number, number] => [110 * (k + 1), 0.2 * v]),
    ).map((v, i) => v * Math.exp(-i / SR / 0.35));
    const tight = dark.map((v, i) => Math.tanh(20 * (v - (dark[i - 60] ?? 0))));
    expect(compared(tight, dark).offset).toBeNull();
    const negative = dark.map((v) => -v);
    expect(compared(negative, dark).offset).toEqual({ seconds: 0, flipped: true });
    // Nothing in common.
    expect(compared(riff, plucks(117, 139, 156, 175, 117, 208).reverse()).offset).toBeNull();
  });

  it('notices that a signal is missing', () => {
    const silence = new Float32Array(riff.length);
    const none = compared(silence, silence);
    expect([none.level, none.silent, none.offset]).toEqual([null, null, null]);
    expect([compared(riff, silence).silent, compared(riff, silence).level]).toEqual(['B', null]);
    expect(compared(silence, riff).silent).toBe('A');
    const c = compared(silence, riff);
    feed(c, [riff, riff]);
    expect(c.silent).toBeNull();
    feed(c, [riff, silence]);
    expect(c.silent).toBe('B');
  });

  it('keeps its findings in a pause', () => {
    const c = compared(
      riff.map((v) => -v / 2),
      riff,
    );
    const { level, offset } = c;
    feed(c, [new Float32Array(5 * SR), new Float32Array(5 * SR)]);
    expect(c.level).toBeCloseTo(level ?? 0, 1);
    expect(c.offset).toEqual(offset);
  });

  it('works at any sample rate', () => {
    for (const sr of [44100, 96000, 192000]) {
      const c = new CompareAnalysis(sr);
      feed(c, [riff.map((v) => -v), riff]);
      expect(c.offset).toEqual({ seconds: 0, flipped: true });
    }
  });

  it('takes no harm from broken samples', () => {
    const c = new CompareAnalysis(SR);
    c.hear([Float32Array.of(NaN, 1, 0), Float32Array.of(0, Infinity, 0)]);
    c.hear([]);
    feed(c, [riff, riff]);
    expect(c.offset).toEqual({ seconds: 0, flipped: false });
    expect(c.level).toBeCloseTo(0, 0);
  });
});

describe('oscilloscope', () => {
  /** The picture after each piece of the signal. */
  const pictures = (channels: Float32Array[], sr = SR) => {
    const a = new OscilloscopeAnalysis(sr);
    const traces: Float32Array[][] = [];
    feed(a, channels, () => {
      a.update();
      traces.push([...a.trace]);
    });
    return { a, traces };
  };
  const furthest = (a: Float32Array, b: Float32Array) =>
    a.reduce((max, v, i) => Math.max(max, Math.abs(v - (b[i] ?? NaN))), 0);

  it('finds the length of a wave, at any sample rate', () => {
    for (const sr of [44100, 48000, 96000, 192000]) {
      for (const hz of [82.4, 110, 196, 440, 880]) {
        const wave = [1, 2, 3, 4].map((k): [number, number] => [hz * k, 0.1 / k]);
        const found = waveLength(sines(1, wave, sr), sr) ?? NaN;
        expect(Math.abs(found * hz - 1), `${hz} Hz at ${sr}`).toBeLessThan(0.1);
      }
    }
    expect(waveLength(new Float32Array(SR), SR)).toBeNull();
  });

  it('shows a few waves', () => {
    for (const [hz, span] of [
      [82.4, 0.04],
      [110, 0.02],
      [220, 0.01],
      [440, 0.005],
      [1200, 0.005],
    ] as const) {
      const { a } = pictures([sines(1, [[hz, 0.2]])]);
      expect(a.span, `${hz} Hz`).toBe(span);
      expect(a.trace[0]).toHaveLength(span * SR);
    }
  });

  it('stands still', () => {
    // With waves that come up through the middle several times, and not in step with the pieces.
    const waves: [number, number][][] = [
      [[110.3, 0.5]],
      [
        [98.7, 0.2],
        [3 * 98.7, 0.3],
        [4 * 98.7, 0.2],
      ],
      [
        [82.4, 0.05],
        [2 * 82.4, 0.4],
        [5 * 82.4, 0.3],
      ],
    ];
    for (const wave of waves) {
      const { traces } = pictures([sines(2, wave)]);
      const last = traces.slice(-30).map(([left]) => left ?? new Float32Array());
      last.slice(1).forEach((trace, i) => {
        // It moves by less than a sample.
        expect(furthest(trace, last[i] ?? trace)).toBeLessThan(0.1);
        expect(Math.abs(trace[0] ?? 1)).toBeLessThan(0.1);
        expect(trace[2]).toBeGreaterThan(0);
      });
    }
  });

  it('shows both sides at the same time', () => {
    const left = sines(1, [[220, 0.1]]);
    const { a } = pictures([left, left.map((v) => -2 * v)]);
    const [l, r] = a.trace;
    expect(a.trace).toHaveLength(2);
    l?.forEach((v, i) => {
      expect(r?.[i]).toBeCloseTo(-2 * v, 5);
    });
    expect(a.peak).toBeCloseTo(0.2, 1);
  });

  it('keeps its picture while nothing comes', () => {
    const { a } = pictures([sines(1, [[220, 0.1]])]);
    const { trace } = a;
    a.update();
    expect(a.trace).toBe(trace);
  });

  it('takes silence and broken samples', () => {
    const { a } = pictures([new Float32Array(SR)]);
    expect(a.trace[0]?.every((v) => v === 0)).toBe(true);
    expect(a.top).toBeGreaterThan(0);
    a.hear([Float32Array.of(NaN, Infinity, 0.5)]);
    a.update();
    expect(a.peak).toBe(0.5);
    expect(a.trace[0]?.every((v) => Number.isFinite(v))).toBe(true);
  });
});
