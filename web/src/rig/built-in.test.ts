import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KlirrDsp, instantiate } from '../audio/dsp';
import {
  activeParams,
  configFor,
  flatten,
  graphFromDocument,
  hasFootswitch,
  intersects,
  isHidden,
  itemRect,
  itemsIn,
  liveNodes,
  MAX_NODES,
  snippetFromRaw,
  type Graph,
  type Rect,
} from '../graph';
import {
  NORDLICHT_CLEAN,
  NORDLICHT_LEAD,
  NORDLICHT_RHYTHM,
  NORDLICHT_SECOND,
} from '../samples/riffs';
import { Samples } from '../samples/library';
import { render } from '../samples/synth';
import { builtInLanes, builtInRigs, LANES, SHOWCASE } from './built-in';
import { rigCatalogue } from './catalogue';
import { PLAYER, sampleOf } from './player';

const cat = rigCatalogue();
const utf8 = (text: string) => new TextEncoder().encode(text);
const cablesIn = (chains: readonly (readonly string[])[]) =>
  chains.reduce((n, c) => n + c.length - 1, 0);

/** What is side by side does not overlap, and what is in an open lane is within it. */
function expectTidy(g: Graph): void {
  for (const scope of [null, ...Object.keys(g.lanes)]) {
    const { nodes, lanes } = itemsIn(g, scope);
    const shown = [...nodes, ...lanes].filter((i) => !isHidden(g, i.id));
    const rects = shown.map((i) => itemRect(g, cat, i.id) as Rect);
    rects.forEach((a, i) => {
      for (const b of rects.slice(i + 1)) expect(intersects(a, b), shown[i]?.id).toBe(false);
    });
  }
}

describe('what comes with Klirr', () => {
  it('has settings that its nodes have, within their ranges', () => {
    for (const plan of [...LANES, SHOWCASE]) {
      for (const [id, { type, params = {}, config = {} }] of Object.entries(plan.nodes)) {
        const name = `${plan.key}, ${id}`;
        const def = cat.get(type);
        if (!def) throw new Error(name);
        for (const key of Object.keys(config)) expect(def.defaultConfig, name).toHaveProperty(key);
        const known = activeParams(def, configFor(def, config));
        for (const [key, value] of Object.entries(params)) {
          const p = known.find((k) => k.name === key);
          expect(p, `${name}: ${key}`).toBeDefined();
          expect(value).toBeGreaterThanOrEqual(p?.min ?? NaN);
          expect(value).toBeLessThanOrEqual(p?.max ?? NaN);
        }
      }
    }
  });

  it('has lanes that can be added to any rig, and bypassed', () => {
    const lanes = builtInLanes(cat);
    expect(new Set(lanes.map((l) => l.name)).size).toBe(LANES.length);
    lanes.forEach(({ name, lane }, i) => {
      const g = snippetFromRaw(lane, cat)?.graph;
      const plan = LANES[i];
      const [top, ...others] = Object.values(g?.lanes ?? {});
      if (!g || !plan || !top) throw new Error(name);
      expect(others).toEqual([]);
      expect(top).toMatchObject({ name, parent: null, collapsed: false, x: 0, y: 0 });
      expect(hasFootswitch(g, cat, top)).toBe(true);
      // Nothing was dropped as broken.
      expect(Object.keys(g.nodes)).toHaveLength(Object.keys(plan.nodes).length);
      expect(Object.keys(g.cables)).toHaveLength(cablesIn(plan.chains));
      expectTidy(g);
    });
  });
});

describe('the showcase', () => {
  const [showcase, ...others] = builtInRigs(cat);
  const g = graphFromDocument(showcase?.rig, cat);

  it('is all plugged in, and leaves room for more', () => {
    expect(others).toEqual([]);
    const cables = [SHOWCASE, ...LANES].reduce((n, p) => n + cablesIn(p.chains), 0);
    expect(Object.keys(g.cables)).toHaveLength(cables);
    expect(liveNodes(g, cat).size).toBeGreaterThanOrEqual(Object.keys(g.nodes).length);
    expect(Object.keys(g.nodes).length).toBeLessThan(MAX_NODES - 10);
    expectTidy(g);
  });

  it('plays the parts of one piece', () => {
    const engine = { running: false, loadRecording: () => Promise.resolve(), nodeAction: () => {} };
    const samples = new Samples({ engine, start: () => Promise.resolve(true) });
    const keys = Object.values(g.nodes)
      .filter((n) => n.type === PLAYER)
      .map(sampleOf);
    expect(new Set(keys).size).toBe(4);
    for (const key of keys) expect(samples.areParts(key, keys[0] ?? '')).toBe(true);
  });

  it('sounds loud enough, wide, and good in mono, without the limiter', async () => {
    const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    const parts = {
      lead: NORDLICHT_LEAD,
      second: NORDLICHT_SECOND,
      rhythm: NORDLICHT_RHYTHM,
      clean: NORDLICHT_CLEAN,
    };
    for (const [part, riff] of Object.entries(parts)) {
      const key = utf8(`riff-nordlicht-${part}`);
      expect(d.loadRecording(key, render(riff).samples, 1, 48000)).toBeNull();
    }
    expect(d.setTopology(utf8(JSON.stringify(flatten(g, cat))))).toBeNull();
    for (let i = 0; i < 20; i++) d.process(undefined, 128); // until the graph has changed
    for (const part of Object.keys(parts))
      expect(d.nodeAction(utf8(part), utf8('play'))).toBe(true);
    let [left, right, both, mono, peak, limited] = [0, 0, 0, 0, 0, 0];
    const blocks = 6 * 375; // six seconds
    for (let i = 0; i < blocks; i++) {
      const [l, r] = d.process(undefined, 128);
      l.forEach((x, k) => {
        const y = r[k] ?? NaN;
        left += x * x;
        right += y * y;
        both += x * y;
        mono += ((x + y) / 2) ** 2;
        peak = Math.max(peak, Math.abs(x), Math.abs(y));
      });
      limited = Math.max(limited, Math.abs(d.takeMeters().limiterDb));
    }
    const db = (power: number) => 10 * Math.log10(power / (blocks * 128));
    expect(db((left + right) / 2)).toBeGreaterThan(-22);
    expect(peak).toBeLessThan(0.89);
    expect(limited).toBeLessThan(0.1);
    expect(Math.abs(db(left) - db(right))).toBeLessThan(2);
    expect(both / Math.sqrt(left * right)).toBeLessThan(0.7);
    expect(db(mono)).toBeGreaterThan(db((left + right) / 2) - 3);
  });
});
