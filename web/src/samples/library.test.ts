import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KlirrDsp, instantiate } from '../audio/dsp';
import { parseTaps } from '../audio/taps';
import { Samples } from './library';
import { MAX_SECONDS, toSound, type Sound } from './sound';
import { playerProgress, playerStatus, playerText } from './status';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('samples', () => {
  /** What the engine was told, in order. */
  let told: string[];
  let engine: {
    running: boolean;
    loadRecording: (key: string, sound: Sound) => Promise<void>;
    nodeAction: (nodes: readonly string[], action: string) => void;
  };
  let samples: Samples;
  const start = vi.fn<() => Promise<boolean>>();

  beforeEach(() => {
    told = [];
    engine = {
      running: false,
      loadRecording: (key) => {
        told.push(`load ${key}`);
        return Promise.resolve();
      },
      nodeAction: (nodes, action) => {
        told.push(`${nodes.join('+')} ${action}`);
      },
    };
    start.mockReset().mockImplementation(() => {
      told.push('start');
      engine.running = true;
      return Promise.resolve(true);
    });
    samples = new Samples({ engine, start });
  });

  it('are found by their key, the first one also without', () => {
    const [first, ...more] = samples.list();
    expect(more.length).toBeGreaterThan(0);
    expect(samples.find('')).toBe(first);
    for (const s of samples.list()) expect(samples.find(s.key)).toBe(s);
    expect(samples.find('nope')).toBeUndefined();
  });

  it('start the audio right in the click, then play', async () => {
    const done = samples.play({ node: 'p', key: '' });
    expect(told[0]).toBe('start');
    await done;
    expect(told).toEqual(['start', 'load ', 'p play']);
  });

  it('are loaded once, and fade out before another takes their place', async () => {
    await samples.play({ node: 'p', key: 'riff-blues', setting: '' });
    await samples.play({ node: 'p', key: 'riff-blues', setting: '' });
    await samples.play({ node: 'p', key: 'riff-heavy', setting: '' });
    expect(told).toEqual([
      ...['start', 'load ', 'p play'],
      ...['p stop', 'p play'],
      ...['p stop', 'load ', 'p play'],
    ]);
  });

  it('start together when they are parts of one piece, once all of them are there', async () => {
    const [lead, second, heavy] = ['riff-nordlicht-lead', 'riff-nordlicht-second', 'riff-heavy'];
    expect(samples.areParts(lead, second)).toBe(true);
    expect(samples.areParts(lead, heavy)).toBe(false);
    expect(samples.areParts(heavy, heavy)).toBe(false);
    expect(samples.areParts('nope', 'nope')).toBe(false);
    await samples.play({ node: 'p', key: lead }, { node: 'q', key: second });
    samples.stop('p', 'q');
    expect(told).toEqual(['start', `load ${lead}`, `load ${second}`, 'p+q play', 'p+q stop']);
  });

  it('are files too, read when they are played', async () => {
    const sound: Sound = { samples: new Float32Array(8), channels: 1, sampleRate: 48000 };
    const load = vi.fn(() => Promise.resolve(sound));
    const changed = vi.fn();
    samples.onChange(changed);
    const file = { key: 'file-1', name: 'Take.wav', load };
    samples.setFiles([file]);
    expect(changed).toHaveBeenCalledOnce();
    expect(samples.list().at(-1)).toBe(file);
    expect(load).not.toHaveBeenCalled();
    // Twice at once: the second waits for the file as well.
    await Promise.all([
      samples.play({ node: 'p', key: 'file-1' }),
      samples.play({ node: 'q', key: 'file-1' }),
    ]);
    expect(load).toHaveBeenCalledOnce();
    expect(told.filter((t) => t.startsWith('load'))).toEqual(['load file-1']);
    expect(told.indexOf('q play')).toBeGreaterThan(told.indexOf('load file-1'));
    samples.setFiles([]);
    expect(samples.riffs).toEqual(samples.list());
    await expect(samples.play({ node: 'p', key: 'file-1' })).rejects.toThrow('not here');
  });

  it('do not play if the audio does not start, or the engine refuses them', async () => {
    start.mockResolvedValue(false);
    await samples.play({ node: 'p', key: '' });
    expect(told).toEqual(['load ']);
    engine.running = true;
    engine.loadRecording = () => Promise.reject(new Error('no memory'));
    await expect(samples.play({ node: 'p', key: 'riff-blues' })).rejects.toThrow('no memory');
    // Another try is one.
    await expect(samples.play({ node: 'p', key: 'riff-blues' })).rejects.toThrow('no memory');
    expect(told).not.toContain('p play');
  });
});

describe('sound files', () => {
  const tone = (n: number, level: number) =>
    Float32Array.from({ length: n }, (_, i) => level * Math.sin(i / 5));

  it('are brought to the level of a guitar, but silence is not', () => {
    const peak = (s: Sound) => s.samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    expect(peak(toSound([tone(1000, 1)], 48000))).toBeCloseTo(0.5, 3);
    expect(peak(toSound([tone(1000, 0.1)], 48000))).toBeCloseTo(0.5, 3);
    expect(peak(toSound([tone(1000, 0.0001)], 48000))).toBeCloseTo(0.0016, 5);
    expect(() => toSound([new Float32Array(10)], 48000)).toThrow(/silent/);
  });

  it('keep two channels only if they differ', () => {
    const [a, b] = [tone(100, 0.5), tone(100, 0.25)];
    expect(toSound([a, a.slice()], 44100)).toMatchObject({ channels: 1, sampleRate: 44100 });
    const stereo = toSound([a, b, a], 44100);
    expect(stereo.channels).toBe(2);
    // All of the left, then all of the right, both raised by the same.
    expect(stereo.samples).toHaveLength(200);
    expect(stereo.samples[107]).toBeCloseTo((stereo.samples[7] ?? 0) / 2, 5);
  });

  it('must have sound in them, and not too much', () => {
    expect(() => toSound([], 48000)).toThrow(/no sound/);
    expect(() => toSound([new Float32Array(0)], 48000)).toThrow(/no sound/);
    expect(() => toSound([new Float32Array(100 * MAX_SECONDS + 1)], 100)).toThrow(/5 minutes/);
  });
});

describe('the player in the engine', () => {
  it('plays with no input, and says where it is (run `npm run build:wasm` first)', async () => {
    const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    const run = (blocks: number) => {
      let peak = 0;
      for (let i = 0; i < blocks; i++) {
        for (const x of d.process(undefined, 128)[0]) peak = Math.max(peak, Math.abs(x));
      }
      return peak;
    };
    const status = () => {
      const taps = parseTaps(d.takeTaps() ?? new ArrayBuffer(0));
      return playerStatus(taps.find((t) => t.node === 'player')?.channels[0]);
    };
    expect(status()).toBeNull();
    const second = Float32Array.from({ length: 24000 }, (_, i) => 0.4 * Math.sin(i / 20));
    const load = (channels: number) => d.loadRecording(utf8(''), second, channels, 24000);
    expect(new TextDecoder().decode(load(3) ?? undefined)).toMatch(/mono nor stereo/);
    expect(load(1)).toBeNull();
    expect(run(100)).toBeLessThan(1e-3);
    expect(status()).toEqual({ playing: false, position: 0, length: 1 });

    expect(d.nodeAction(utf8('player'), utf8('play'))).toBe(true);
    expect(run(375 / 3)).toBeGreaterThan(0.02);
    expect(status()?.position).toBeCloseTo(1 / 3, 2);
    expect(playerProgress(status())).toBeCloseTo(1 / 3, 2);
    d.nodeAction(utf8('player'), utf8('stop'));
    run(375);
    expect(run(10)).toBeLessThan(1e-3);
    expect(playerProgress(status())).toBe(0);
  });

  it('is shown in minutes and seconds', () => {
    expect(playerText(null)).toBe('');
    expect(playerText({ playing: true, position: 7.9, length: 65 })).toBe('0:07 / 1:05');
    expect(playerText({ playing: false, position: 7.9, length: 65 })).toBe('0:00 / 1:05');
  });
});
