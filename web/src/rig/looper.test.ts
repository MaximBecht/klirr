import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { instantiate, KlirrDsp } from '../audio/dsp';
import { parseTaps } from '../audio/taps';
import { looperProgress, looperStatus, looperText } from './looper';

const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('looper', () => {
  it('says what the engine does (run `npm run build:wasm` first)', async () => {
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    const end = (node: string, port: string) => ({ node, port });
    const rig = {
      nodes: ['input', 'looper', 'output'].map((type) => ({ id: type, type })),
      cables: [
        { from: end('input', 'out'), to: end('looper', 'in') },
        { from: end('looper', 'out'), to: end('output', 'in') },
      ],
    };
    expect(d.setTopology(utf8(JSON.stringify(rig)))).toBeNull();
    const act = (action: string) => d.nodeAction(utf8('looper'), utf8(action));
    /** Plays a steady level for some blocks of 128 samples; returns the last sample. */
    const play = (level: number, blocks: number) => {
      const input = new Float32Array(128).fill(level);
      let last = 0;
      for (let i = 0; i < blocks; i++) last = d.process(input, 128)[0][127] ?? NaN;
      return last;
    };
    const status = () => {
      const taps = parseTaps(d.takeTaps() ?? new ArrayBuffer(0));
      expect(taps.map((t) => t.node)).toEqual(['looper']);
      return looperStatus(taps[0]?.channels[0]);
    };
    play(0, 20); // through the dip
    expect(status()).toEqual({
      state: 'empty',
      position: 0,
      length: 0,
      max: 60,
      undo: 'nothing',
    });
    expect(act('press')).toBe(true);
    play(0.25, 375); // a second
    expect(looperText(status())).toBe('REC 1.0 s');
    expect(looperProgress(status())).toBeCloseTo(1 / 60, 5);
    act('press');
    expect(play(0, 375 / 3)).toBeCloseTo(0.25, 5);
    expect(looperText(status())).toBe('PLAY 0.3 / 1.0 s');
    expect(looperProgress(status())).toBeCloseTo(1 / 3, 5);
    act('press');
    play(0.25, 375 / 3);
    expect(looperText(status())).toBe('DUB 0.7 / 1.0 s');
    expect(status()?.undo).toBe('undo');
    act('undo');
    expect(status()).toMatchObject({ state: 'playing', undo: 'redo' });
    act('stop');
    play(0, 10);
    expect(looperText(status())).toBe('STOP 1.0 s');
    expect(looperProgress(status())).toBe(0);
    act('clear');
    expect(looperText(status())).toBe('NO LOOP YET');
    expect(act('dance')).toBe(false);
  });

  it('says so when there is no audio', () => {
    expect(looperStatus(undefined)).toBeNull();
    expect(looperStatus(new Float32Array([99, 0, 0, 0, 0]))).toBeNull();
    expect(looperText(null)).toBe('AUDIO IS OFF');
    expect(looperProgress(null)).toBe(0);
  });
});
