import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { P } from '../params';
import { modelInfo } from '../models/types';
import { KlirrDsp, instantiate, prepareModel, readModelInfo } from './dsp';

const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));

async function dsp(sampleRate = 48000): Promise<KlirrDsp> {
  return new KlirrDsp(await instantiate(wasm), sampleRate);
}

function sine(n: number, freq: number, amp: number, sr = 48000): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / sr));
}

describe('KlirrDsp', () => {
  it('rejects unsupported sample rates', async () => {
    const x = await instantiate(wasm);
    expect(() => new KlirrDsp(x, 100)).toThrow(/sample rate/);
  });

  it('processes audio and reports meters', async () => {
    const d = await dsp();
    d.setParam(P.Channel, 2);
    d.setParam(P.Gain, 0.8);
    expect(d.getParam(P.Channel)).toBe(2);
    const input = sine(48000, 110, 0.3);
    let peak = 0;
    let finite = true;
    for (let i = 0; i < input.length; i += 128) {
      for (const s of d.process(input.subarray(i, i + 128), 128)[0]) {
        finite &&= Number.isFinite(s);
        peak = Math.max(peak, Math.abs(s));
      }
    }
    expect(finite).toBe(true);
    expect(peak).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(1);
    const m = d.takeMeters();
    expect(m.inputPeak).toBeCloseTo(0.3, 2);
    expect(m.outputPeak).toBeCloseTo(peak, 5);
    expect(m.gateOpen).toBe(true);
  });

  it('gives the same output for any block size', async () => {
    const input = sine(4096, 196, 0.4);
    const run = async (block: number) => {
      const d = await dsp();
      d.setParam(P.Channel, 1);
      const out: number[] = [];
      for (let i = 0; i < input.length; i += block) {
        const chunk = input.subarray(i, i + block);
        out.push(...d.process(chunk, chunk.length)[0]);
      }
      return out;
    };
    const a = await run(128);
    expect(await run(37)).toEqual(a);
    expect(await run(1024)).toEqual(a);
  });

  it('reports the tuner pitch with the meters and mutes while tuning', async () => {
    const d = await dsp();
    const input = sine(24000, 110, 0.3);
    const run = () => {
      let last: Float32Array = new Float32Array(0);
      for (let i = 0; i < input.length; i += 128)
        [last] = d.process(input.subarray(i, i + 128), 128);
      return last;
    };
    run();
    expect(d.takeMeters().pitchHz).toBe(0); // off by default
    d.setTuner(true, true);
    const out = run();
    const m = d.takeMeters();
    expect(m.pitchHz).toBeCloseTo(110, 1);
    expect(m.pitchClarity).toBeGreaterThan(0.9);
    expect(Math.max(...out.map(Math.abs))).toBeLessThan(1e-4);
    d.setTuner(false, false);
    expect(d.takeMeters().pitchHz).toBe(0);
  });

  it('plays the metronome past the tuner, and says where in the bar it is', async () => {
    const d = await dsp();
    const run = (blocks: number) => {
      let peak = 0;
      for (let i = 0; i < blocks; i++)
        for (const v of d.process(new Float32Array(128), 128)[1])
          peak = Math.max(peak, Math.abs(v));
      return peak;
    };
    d.setTuner(true, true);
    run(20);
    expect(d.takeMeters().beat).toBe(0);
    const rhythm = { bpm: 120, beats: 3, clicks: 1, level: 1 };
    d.setMetronome(true, rhythm);
    expect(run(20)).toBeGreaterThan(0.3);
    expect(Math.floor(d.takeMeters().beat)).toBe(1);
    run(190);
    expect(Math.floor(d.takeMeters().beat)).toBe(2);
    d.setMetronome(false, rhythm);
    run(100);
    expect(run(200)).toBeLessThan(1e-3);
    expect(d.takeMeters().beat).toBe(0);
  });

  it('plays in stereo', async () => {
    const d = await dsp();
    const input = sine(128, 1000, 0.3);
    const peaks = () => {
      for (let i = 0; i < 50; i++) d.process(input, 128);
      return d.process(input, 128).map((side) => Math.max(...side.map(Math.abs)));
    };
    const [left, right] = peaks();
    expect(left).toBeGreaterThan(0.01);
    expect(right).toBe(left); // the default rig is mono
    const rig = {
      nodes: [
        { id: 'in', type: 'input' },
        { id: 'mix', type: 'mix', config: { stereo: true }, params: { pan: 1 } },
        { id: 'out', type: 'output' },
      ],
      cables: [
        { from: { node: 'in', port: 'out' }, to: { node: 'mix', port: 'in' } },
        { from: { node: 'mix', port: 'out' }, to: { node: 'out', port: 'in' } },
      ],
    };
    expect(d.setTopology(new TextEncoder().encode(JSON.stringify(rig)))).toBeNull();
    d.reset();
    const [muted, loud] = peaks();
    expect(muted).toBe(0);
    expect(loud).toBeGreaterThan(0.2);
  });

  it('treats a missing input as silence', async () => {
    const d = await dsp();
    const out = d.process(undefined, 128);
    expect(out.map((side) => side.length)).toEqual([128, 128]);
    expect(d.takeMeters().inputPeak).toBe(0);
  });

  it('loads a custom IR, also after memory has grown', async () => {
    const d = await dsp();
    const ir = Float32Array.from({ length: 48000 }, (_, i) => Math.exp(-i / 300) * Math.cos(i));
    expect(d.loadIr(new Uint8Array(), ir, 48000)).toBe(0);
    expect(d.loadIr(new Uint8Array(), new Float32Array(64), 48000)).toBe(4); // silent
    expect(d.loadIr(new Uint8Array(), new Float32Array(0), 48000)).toBe(1); // empty
    d.setParam(P.Cabinet, 3);
    // Views are rebuilt if the loads grew wasm memory.
    const out = d.process(sine(128, 440, 0.2), 128);
    for (const side of out) expect(side.every(Number.isFinite)).toBe(true);
  });

  it('plays a NAM model that another instance prepared', async () => {
    const file = readFileSync(
      new URL('../../../crates/klirr-rig/tests/boost.nam', import.meta.url),
    );
    const main = await instantiate(wasm);
    const raw: unknown = JSON.parse(new TextDecoder().decode(readModelInfo(main, file)));
    const info = modelInfo({ ...(raw as object), name: 'boost.nam' });
    expect(info).toMatchObject({ name: 'boost', gearType: 'pedal', inputLevelDbu: 12 });
    const utf8 = (text: string) => new TextEncoder().encode(text);
    const rig = utf8(
      JSON.stringify({
        nodes: [
          { id: 'in', type: 'input' },
          { id: 'nam', type: `nam:${info?.id ?? ''}` },
          { id: 'out', type: 'output' },
        ],
        cables: [
          { from: { node: 'in', port: 'out' }, to: { node: 'nam', port: 'in' } },
          { from: { node: 'nam', port: 'out' }, to: { node: 'out', port: 'in' } },
        ],
      }),
    );
    const d = await dsp(44100);
    const refused = d.setTopology(rig);
    expect(refused && new TextDecoder().decode(refused)).toMatch(/not loaded/);
    const id = utf8(info?.id ?? '');
    expect(d.loadModel(id, utf8('nonsense'))).not.toBeNull();
    expect(d.loadModel(id, prepareModel(main, file))).toBeNull();
    expect(d.setTopology(rig)).toBeNull();
    const input = sine(8192, 1000, 0.1, 44100);
    let peak = 0;
    for (let i = 0; i < input.length; i += 128) {
      const [out] = d.process(input.subarray(i, i + 128), 128);
      if (i > 4096) for (const s of out) peak = Math.max(peak, Math.abs(s));
    }
    expect(peak).toBeCloseTo(0.2, 2); // it plays twice as loud

    expect(() => readModelInfo(main, utf8('RIFF'))).toThrow(/\.nam/);
    expect(() => prepareModel(main, utf8('RIFF'))).toThrow(/\.nam/);
  });
});
