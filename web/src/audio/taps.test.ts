import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { instantiate, KlirrDsp } from './dsp';
import { parseTaps } from './taps';

const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));
const utf8 = (text: string) => new TextEncoder().encode(text);

const cable = (from: string, to: string) => ({
  from: { node: from, port: 'out' },
  to: { node: to, port: 'in' },
});

describe('taps', () => {
  it('bring what analyzers hear (run `npm run build:wasm` first)', async () => {
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    expect(d.takeTaps()).toBeNull(); // the default rig has none
    const rig = {
      nodes: [
        { id: 'i', type: 'input' },
        { id: 'löud', type: 'level' },
        { id: 'both sides', type: 'spectrum', config: { stereo: true } },
        { id: 'o', type: 'output' },
      ],
      cables: [cable('i', 'löud'), cable('löud', 'both sides'), cable('both sides', 'o')],
    };
    expect(d.setTopology(utf8(JSON.stringify(rig)))).toBeNull();
    d.reset();
    const input = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i * 0.1) * 0.25);
    d.process(input, 128);
    const taps = parseTaps(d.takeTaps() ?? new ArrayBuffer(0));
    expect(taps.map((t) => t.node)).toEqual(['löud', 'both sides']);
    expect(taps[0]?.channels).toEqual([input]);
    expect(taps[1]?.channels).toEqual([input, input]);
    expect(d.takeTaps()).toBeNull();
  });

  it('that are cut off are left out', () => {
    expect(parseTaps(new ArrayBuffer(0))).toEqual([]);
    expect(parseTaps(new ArrayBuffer(7))).toEqual([]);
    const packet = new Uint32Array([4, 1, 100, 0, 0]);
    expect(parseTaps(packet.buffer)).toEqual([]);
  });
});
