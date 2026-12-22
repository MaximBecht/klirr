import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KlirrDsp, instantiate, readText, writeText, type KlirrExports } from '../audio/dsp';
import {
  activeParams,
  addNode,
  configFor,
  emptyGraph,
  flatten,
  graphFromDocument,
  liveNodes,
  randomId,
  type Config,
  type NodeTypeDef,
} from '../graph';
import { modelInfo } from '../models/types';
import { P, defaults } from '../params';
import {
  MIX_INPUTS,
  NODE_ABOUT,
  RIG_TYPES,
  defaultRig,
  namType,
  rigCatalogue,
  usesLostIr,
  usesLostSample,
  withoutUnnamedIr,
} from './catalogue';

const wasm = readFileSync(new URL('../wasm/klirr.wasm', import.meta.url));
const utf8 = (text: string) => new TextEncoder().encode(text);
const text = (x: KlirrExports) => new TextDecoder().decode(readText(x));

interface EngineType {
  type: string;
  label: string;
  category: string;
  config: { key: string; default: boolean | number | string; min?: number; max?: number }[];
  ports: { id: string; direction: string; channels: number }[];
  params: {
    name: string;
    min: number;
    max: number;
    default: number;
    unit: string;
    stepped: boolean;
  }[];
  actions: string[];
}

/** The engine's entry for a node type with a config. */
function engineType(x: KlirrExports, type: string, config: Config): EngineType {
  const [t, c] = [utf8(type), utf8(JSON.stringify(config))];
  writeText(x, t, c);
  expect(x.klirr_node_type(t.length, c.length), text(x)).toBeGreaterThan(0);
  return JSON.parse(text(x)) as EngineType;
}

function expectSame(x: KlirrExports, key: string, config: Config): void {
  const def = RIG_TYPES.find((d) => d.key === key);
  if (!def) throw new Error(key);
  const theirs = engineType(x, key, engineConfig(def, config));
  expect(def.label).toBe(theirs.label);
  expect(def.category).toBe(theirs.category);
  expectSameShape(def, theirs, config);
}

/** What the engine is told of a config. */
function engineConfig(def: NodeTypeDef, config: Config): Config {
  return Object.fromEntries(
    Object.entries(config).filter(([key]) => !def.editorOnly?.includes(key)),
  );
}

function expectSameShape(def: NodeTypeDef, theirs: EngineType, config: Config): void {
  expect(engineConfig(def, def.defaultConfig)).toEqual(
    Object.fromEntries(theirs.config.map((c) => [c.key, c.default])),
  );
  expect(def.ports(config).map((p) => [p.id, p.dir, p.channels])).toEqual(
    theirs.ports.map((p) => [p.id, p.direction, p.channels]),
  );
  expect(def.actions ?? []).toEqual(theirs.actions);
  const ours = activeParams(def, config);
  expect(ours.map((p) => p.name)).toEqual(theirs.params.map((p) => p.name));
  ours.forEach((p, i) => {
    const q = theirs.params[i];
    const name = `${def.key}.${p.name}`;
    expect(p.min, name).toBeCloseTo(q?.min ?? NaN, 5);
    expect(p.max, name).toBeCloseTo(q?.max ?? NaN, 5);
    expect(p.default, name).toBeCloseTo(q?.default ?? NaN, 5);
    expect(p.stepped, name).toBe(q?.stepped);
  });
}

describe('rig catalogue', () => {
  it('matches the engine (run `npm run build:wasm` first)', async () => {
    const x = await instantiate(wasm);
    x.klirr_catalogue();
    const { types } = JSON.parse(text(x)) as { types: EngineType[] };
    expect(RIG_TYPES.map((d) => d.key)).toEqual(types.map((t) => t.type));
    for (const def of RIG_TYPES) expectSame(x, def.key, def.defaultConfig);
  });

  it('matches the engine for NAM models', async () => {
    const x = await instantiate(wasm);
    const model = modelInfo({ id: 'a'.repeat(32), name: 'Plexi', gearType: 'amp_cab' });
    if (!model) throw new Error('no model');
    const def = namType(model);
    expectSameShape(def, engineType(x, def.key, {}), {});
    expect(def.category).toBe('amp');
    expect(namType({ ...model, gearType: 'pedal' }).category).toBe('pedal');
  });

  it('matches the engine in stereo and with every number of inputs', async () => {
    const x = await instantiate(wasm);
    for (const def of RIG_TYPES) {
      if ('stereo' in def.defaultConfig) {
        expectSame(x, def.key, { ...def.defaultConfig, stereo: true });
      }
    }
    const inputs = engineType(x, 'mix', {}).config.find((c) => c.key === 'inputs');
    expect(inputs).toMatchObject(MIX_INPUTS);
    const { min, max }: { min: number; max: number } = MIX_INPUTS;
    for (let n = min; n <= max; n++) {
      for (const stereo of [false, true]) expectSame(x, 'mix', { stereo, inputs: n });
    }
  });

  it('gives a graph with every type that the engine takes', async () => {
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    const cat = rigCatalogue();
    const nodes = RIG_TYPES.map((def) => ({
      id: def.key,
      type: def.key,
      config: engineConfig(def, configFor(def)),
      bypass: false,
      params: Object.fromEntries(
        activeParams(def, def.defaultConfig).map((p) => [p.name, p.default]),
      ),
    }));
    expect(cat.all()).toHaveLength(nodes.length);
    expect(d.setTopology(utf8(JSON.stringify({ nodes, cables: [] })))).toBeNull();
    const refused = d.setTopology(utf8('{"nodes":[{"id":"a","type":"nope"}]}'));
    expect(new TextDecoder().decode(refused ?? undefined)).toMatch(/unknown node type/);
  });
});

describe('stereo', () => {
  const cat = rigCatalogue();

  it('is how new choruses, delays, reverbs and mixers start, but not stored ones', () => {
    const at = { x: 0, y: 0 };
    for (const def of RIG_TYPES) {
      const r = addNode(emptyGraph(), cat, randomId, { type: def.key, at });
      const added = r.ok ? r.graph.nodes[r.node]?.config.stereo : null;
      if (!('stereo' in def.defaultConfig)) expect(added, def.key).toBeUndefined();
      else expect(added, def.key).toBe(['chorus', 'delay', 'reverb', 'mix'].includes(def.key));
      const read = graphFromDocument({ nodes: [{ id: 'a', type: def.key }] }, cat);
      expect(read.nodes.a?.config.stereo, def.key).not.toBe(true);
    }
  });

  it('is not asked of an output any more: stored ones open', () => {
    const config = { stereo: false, channel: 0 };
    const g = graphFromDocument({ nodes: [{ id: 'a', type: 'output', config }] }, cat);
    expect(g.nodes.a?.config).toEqual({ channel: 0 });
  });
});

describe('default rig', () => {
  const cat = rigCatalogue();

  it('is one chain from input to output, in two rows', () => {
    const g = defaultRig(cat, defaults());
    const flat = flatten(g, cat);
    expect(flat.cables.map((c) => [c.from.node, c.to.node])).toHaveLength(7);
    expect(liveNodes(g, cat).size).toBe(8);
    const rows = new Set(Object.values(g.nodes).map((n) => n.y));
    expect(rows.size).toBeGreaterThanOrEqual(2);
    expect(g.nodes.delay?.y).toBeGreaterThan(g.nodes.amp?.y ?? Infinity);
    expect(g.nodes.delay?.x).toBeLessThan(g.nodes.cab?.x ?? 0);
  });

  it('sounds exactly like the amp with the same settings', async () => {
    const params = defaults();
    params[P.Channel] = 2;
    params[P.Gain] = 0.8;
    params[P.TrebleDb] = 4;
    params[P.DelayMix] = 0.3;
    params[P.ReverbMix] = 0.2;
    const amp = new KlirrDsp(await instantiate(wasm), 48000);
    params.forEach((v, i) => {
      amp.setParam(i, v);
    });
    amp.reset();
    const rig = new KlirrDsp(await instantiate(wasm), 48000);
    const flat = flatten(defaultRig(cat, params), cat);
    expect(rig.setTopology(utf8(JSON.stringify(flat)))).toBeNull();
    rig.reset();
    expect(rig.latencySamples).toBe(amp.latencySamples);
    let difference = 0;
    let peak = 0;
    for (let b = 0; b < 200; b++) {
      const input = Float32Array.from(
        { length: 128 },
        (_, i) => Math.sin((b * 128 + i) * 0.02) * (b % 50 < 25 ? 0.3 : 0),
      );
      const a = amp.process(input, 128)[0].slice();
      rig.process(input, 128)[0].forEach((v, i) => {
        difference = Math.max(difference, Math.abs(v - (a[i] ?? 0)));
        peak = Math.max(peak, Math.abs(v));
      });
    }
    expect(peak).toBeGreaterThan(0.05);
    expect(difference).toBeLessThan(1e-4);
  });

  it('knows which cabinets play an impulse response that is not here', () => {
    const params = defaults();
    params[P.Cabinet] = 3;
    const old = defaultRig(cat, params);
    const none = () => false;
    expect(usesLostIr(defaultRig(cat, defaults()), none)).toBe(false);
    expect(usesLostIr(old, none)).toBe(true);
    // Which one it was, nobody knows.
    const g = withoutUnnamedIr(old);
    expect(g.nodes.cab?.params.cabinet).toBe(1);
    const cab = old.nodes.cab;
    if (!cab) throw new Error('no cabinet');
    const config = { ...cab.config, ir: 'file-1' };
    const named = { ...old, nodes: { ...old.nodes, cab: { ...cab, config } } };
    expect(withoutUnnamedIr(named).nodes.cab).toBe(named.nodes.cab);
    expect(usesLostIr(named, none)).toBe(true);
    expect(usesLostIr(named, (key) => key === 'file-1')).toBe(false);
  });

  it('knows which sample players play a file that is not here', () => {
    const g = defaultRig(cat, defaults());
    const has = (key: string) => key === '' || key === 'riff';
    const playing = (sample: string) => {
      const player = g.nodes.player;
      if (!player) throw new Error('no sample player');
      const config = { ...player.config, sample };
      return { ...g, nodes: { ...g.nodes, player: { ...player, config } } };
    };
    for (const there of [g, playing('riff')]) {
      expect(usesLostSample(there, has)).toBe(false);
    }
    expect(usesLostSample(playing('file'), has)).toBe(true);
  });

  it('says of every node type what it does, in one line', () => {
    expect(Object.keys(NODE_ABOUT).sort()).toEqual(RIG_TYPES.map((t) => t.key).sort());
    for (const { key } of RIG_TYPES) {
      const about = NODE_ABOUT[key] ?? '';
      expect(about.length, key).toBeGreaterThan(20);
      expect(about.length, `${key} fits into the menu`).toBeLessThanOrEqual(90);
    }
  });

  it('changes nodes of the running rig', async () => {
    const d = new KlirrDsp(await instantiate(wasm), 48000);
    const flat = flatten(defaultRig(cat, defaults()), cat);
    expect(d.setTopology(utf8(JSON.stringify(flat)))).toBeNull();
    d.reset();
    expect(d.setNodeParam(utf8('output'), utf8('level_db'), -60)).toBe(true);
    expect(d.setNodeParam(utf8('output'), utf8('nope'), 0)).toBe(false);
    const before = d.latencySamples;
    expect(d.setNodeBypass(utf8('cab'), true)).toBe(true);
    expect(d.latencySamples).toBeLessThan(before);
    expect(d.setNodeBypass(utf8('nope'), true)).toBe(false);
  });
});
