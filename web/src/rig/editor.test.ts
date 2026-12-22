import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  channelsFrom,
  flatten,
  graphFromDocument,
  graphToDocument,
  isMissing,
  jackPosition,
  nodeSize,
  signalChannels,
  type FlatGraph,
} from '../graph';
import type { ModelInfo } from '../models/types';
import { CABINET_CUSTOM, defaults, P } from '../params';
import { nameOf, namType, rigCatalogue } from './catalogue';
import { RigEditor } from './editor';
import { ampRig } from './fixtures.test-util';
import { rigEnabled } from './flag';
import { RigLink, type RigEngine, type RigLinkOptions } from './link';
import {
  configRigStore,
  loadInterfaceDbu,
  loadRig,
  saveInterfaceDbu,
  saveRig,
  storageRigStore,
  type RigField,
} from './store';

const cat = rigCatalogue();
const never = (): never => {
  throw new Error('no such node');
};
let editor: RigEditor;
let messages: string[];
/** The signal path as node ids, for a rig that is one chain. */
const chain = (e = editor) => flatten(e.graph, cat).nodes.map((n) => n.id);
const cableBetween = (a: string, b: string) =>
  Object.values(editor.graph.cables).find((c) => c.from.id === a && c.to.id === b)?.id ?? '';

beforeEach(() => {
  editor = new RigEditor(cat, ampRig(cat, defaults()));
  messages = [];
  editor.onMessage = (m) => messages.push(m);
});

describe('cables', () => {
  it('unplugs, and plugs back in with undo', () => {
    editor.disconnect(cableBetween('cab', 'delay'));
    expect(chain()).toEqual([]); // nothing reaches the output
    editor.undo();
    expect(chain()).toHaveLength(7);
  });

  it('re-patches a pulled cable in one step, pulling out what was in the way', () => {
    const pulled = cableBetween('gate', 'amp');
    // The gate straight into the cabinet, past the amp.
    expect(editor.connect({ id: 'gate', port: 'out' }, { id: 'cab', port: 'in' }, pulled)).toBe(
      true,
    );
    expect(chain()).toEqual(['input', 'gate', 'cab', 'delay', 'reverb', 'output']);
    editor.undo();
    expect(chain()).toContain('amp');
    expect(editor.canUndo).toBe(false);
  });

  it('changes nothing when a cable goes back where it was', () => {
    const pulled = cableBetween('gate', 'amp');
    editor.connect({ id: 'amp', port: 'in' }, { id: 'gate', port: 'out' }, pulled);
    expect(editor.canUndo).toBe(false);
  });

  it('refuses a loop and says why', () => {
    const [from, to] = [
      { id: 'delay', port: 'out' },
      { id: 'gate', port: 'in' },
    ];
    expect(editor.canConnect(from, to)).toBe(false);
    expect(editor.connect(from, to)).toBe(false);
    expect(messages).toEqual(['That would feed the signal back into itself.']);
  });
});

describe('nodes', () => {
  it('adds a node on the grid and selects it', () => {
    const id = editor.addNode('eq', { x: 101, y: 7 }) ?? '';
    expect(editor.graph.nodes[id]).toMatchObject({ type: 'eq', x: 96, y: 0 });
    expect([...editor.selection.nodes]).toEqual([id]);
  });

  it('puts a new node into the selected cable', () => {
    editor.selectCable(cableBetween('amp', 'cab'));
    const id = editor.addNode('eq', { x: 0, y: 0 }) ?? '';
    expect(chain()).toEqual(['input', 'gate', 'amp', id, 'cab', 'delay', 'reverb', 'output']);
    // In between, with its jacks on the cable; the cabinet made room.
    const { amp, cab, [id]: eq } = editor.graph.nodes;
    if (!amp || !cab || !eq) throw new Error();
    expect(eq.y).toBe(amp.y);
    expect(eq.x - amp.x - nodeSize(editor.graph, cat, amp).w).toBe(64);
    expect(cab.x - eq.x - nodeSize(editor.graph, cat, eq).w).toBe(64);
    editor.undo();
    expect(chain()).toHaveLength(7);
    expect(editor.selection.nodes.size).toBe(0);
  });

  it('puts a splitter or a mixer into the selected cable, at its first jacks', () => {
    for (const type of ['split', 'mix', 'lr_split', 'lr_join']) {
      editor.selectCable(cableBetween('amp', 'cab'));
      const id = editor.addNode(type, { x: 0, y: 0 }) ?? '';
      expect(chain()).toContain(id);
      expect(chain()).toHaveLength(8);
      editor.undo();
    }
  });

  it('a node without in and out leaves the selected cable alone', () => {
    editor.selectCable(cableBetween('amp', 'cab'));
    editor.addNode('input', { x: 0, y: 0 });
    expect(chain()).toHaveLength(7);
  });

  it('removes the selection: nodes, or a cable', () => {
    editor.selectItems(['delay', 'reverb']);
    editor.removeSelected();
    expect(Object.keys(editor.graph.nodes)).toHaveLength(5);
    expect(editor.selection.nodes.size).toBe(0);
    editor.selectCable(cableBetween('gate', 'amp'));
    editor.removeSelected();
    expect(cableBetween('gate', 'amp')).toBe('');
  });

  it('makes one undo step of a knob turn and of a drag', () => {
    editor.setParam('amp', 'gain', 0.6);
    editor.setParam('amp', 'gain', 0.7);
    editor.seal();
    editor.setParam('amp', 'gain', 0.9);
    const from = editor.graph;
    const x = from.nodes.amp?.x ?? 0;
    editor.move(from, ['amp'], 16, 0, 'drag');
    editor.move(from, ['amp'], 48, 0, 'drag');
    expect(editor.graph.nodes.amp?.x).toBe(x + 48);
    editor.undo();
    expect(editor.graph.nodes.amp?.x).toBe(x);
    expect(editor.graph.nodes.amp?.params.gain).toBe(0.9);
    editor.undo();
    expect(editor.graph.nodes.amp?.params.gain).toBe(0.7);
    editor.undo();
    expect(editor.graph.nodes.amp?.params.gain).toBe(0.5);
    expect(editor.canUndo).toBe(false);
  });

  it('switches models and says when cables come out', () => {
    const mix = editor.addNode('mix', { x: 0, y: 600 }) ?? '';
    editor.connect({ id: 'cab', port: 'out' }, { id: mix, port: 'in2' });
    editor.switchType(mix, 'split');
    expect(messages).toEqual(['One cable came out: its jack is gone.']);
    expect(editor.graph.nodes[mix]?.type).toBe('split');
  });

  it('keeps the cables of an A/B-Y that becomes a left/right split, and of a mixer', () => {
    editor.disconnect(cableBetween('cab', 'delay'));
    const split = editor.addNode('split', { x: 0, y: 600 }) ?? '';
    const mix = editor.addNode('mix', { x: 400, y: 600 }) ?? '';
    editor.connect({ id: 'cab', port: 'out' }, { id: split, port: 'in' });
    editor.connect({ id: split, port: 'out_a' }, { id: mix, port: 'in' });
    editor.connect({ id: split, port: 'out_b' }, { id: mix, port: 'in2' });
    editor.connect({ id: mix, port: 'out' }, { id: 'delay', port: 'in' });
    const { cables } = editor.graph;
    editor.switchType(split, 'lr_split');
    editor.switchType(mix, 'lr_join');
    expect(editor.graph.cables).toEqual(cables);
    expect(messages).toEqual([]);
    const channels = Object.values(cables)
      .filter((c) => c.from.id === split || c.from.id === mix)
      .map((c) => signalChannels(editor.graph, cat, c));
    expect(channels).toEqual([1, 1, 2]);
  });
});

describe('adding to a cable in the hand', () => {
  const out = { id: 'reverb', port: 'out' };
  const into = { id: 'output', port: 'in' };
  beforeEach(() => {
    editor.disconnect(cableBetween('reverb', 'output'));
  });

  it('plugs the node in, with its jack where the cable ends, in one step', () => {
    const before = editor.graph;
    const id = editor.addNode('eq', { x: 803, y: 405 }, out) ?? '';
    expect(cableBetween('reverb', id)).not.toBe('');
    expect(jackPosition(editor.graph, cat, { id, port: 'in' })).toEqual({ x: 800, y: 400 });
    editor.undo();
    expect(editor.graph).toBe(before);
  });

  it('goes the other way from an input', () => {
    const id = editor.addNode('mix', { x: 320, y: 400 }, into) ?? '';
    expect(cableBetween(id, 'output')).not.toBe('');
    expect(jackPosition(editor.graph, cat, { id, port: 'out' })).toEqual({ x: 320, y: 400 });
  });

  it('leaves the selected cable alone', () => {
    const selected = cableBetween('amp', 'cab');
    editor.selectCable(selected);
    const id = editor.addNode('eq', { x: 800, y: 400 }, out) ?? '';
    expect(cableBetween('amp', 'cab')).toBe(selected);
    expect(cableBetween('reverb', id)).not.toBe('');
  });

  it('is stereo after a stereo node, but not because it goes before one', () => {
    editor.setConfig('reverb', 'stereo', true);
    const after = editor.addNode('eq', { x: 800, y: 400 }, out) ?? '';
    expect(editor.graph.nodes[after]?.config.stereo).toBe(true);
    const before = editor.addNode('eq', { x: 800, y: 800 }, into) ?? '';
    expect(editor.graph.nodes[before]?.config.stereo).toBe(false);
  });

  it('works for new and for saved lanes', () => {
    const lane = editor.addLane({ x: 800, y: 400 }, out) ?? '';
    expect(cableBetween('reverb', lane)).not.toBe('');
    expect(jackPosition(editor.graph, cat, { id: lane, port: 'in' })).toEqual({ x: 800, y: 400 });
    const stored = editor.storedLane(lane);
    editor.undo();
    expect(editor.addStoredLane(stored, { x: 320, y: 400 }, into)).toBe(true);
    const [saved = ''] = editor.selection.lanes;
    expect(cableBetween(saved, 'output')).not.toBe('');
  });

  it('knows what fits', () => {
    const fitting = (plug: typeof out | null) =>
      ['input', 'eq', 'split', 'output'].filter((t) => editor.fitsNode(t, plug));
    expect(fitting(null)).toEqual(['input', 'eq', 'split', 'output']);
    expect(fitting(out)).toEqual(['eq', 'split', 'output']);
    expect(fitting(into)).toEqual(['input', 'eq', 'split']);
    editor.selectCable(cableBetween('amp', 'cab'));
    expect(fitting(null)).toEqual(['eq', 'split']);
    expect(editor.fitsLane(null)).toBe(true);
    // A saved lane whose only jack takes signal.
    editor.selectItems(['output']);
    const lane = editor.addLane({ x: 0, y: 900 }) ?? '';
    editor.removeJack(lane, 'out');
    const stored = editor.storedLane(lane);
    expect(editor.fitsLane(out, stored)).toBe(true);
    expect(editor.fitsLane(into, stored)).toBe(false);
  });
});

describe('copy and paste', () => {
  it('pastes into another rig with fresh ids and the cables between', () => {
    editor.selectItems(['delay', 'reverb']);
    const text = editor.copy() ?? '';
    const other = new RigEditor(cat, ampRig(cat, defaults()));
    expect(other.paste(text, { x: 0, y: 800 })).toBe(true);
    expect(Object.keys(other.graph.nodes)).toHaveLength(9);
    expect(Object.keys(other.graph.cables)).toHaveLength(7);
    expect(other.selection.nodes.size).toBe(2);
  });

  it('leaves other text alone', () => {
    expect(editor.copy()).toBeNull();
    expect(editor.paste('hello', { x: 0, y: 0 })).toBe(false);
    expect(editor.canUndo).toBe(false);
  });
});

describe('what the menu of a node does', () => {
  /** Whether undo takes back what was done, in one step. */
  const isOneStep = (before: unknown) => {
    editor.undo();
    return editor.graph === before && !editor.canUndo;
  };

  it('takes out all the cables of a node, and leaves its neighbours apart', () => {
    const before = editor.graph;
    expect(editor.cablesOf('amp')).toHaveLength(2);
    editor.unplug('amp');
    expect(editor.cablesOf('amp')).toEqual([]);
    expect(Object.keys(editor.graph.cables)).toHaveLength(4);
    expect(editor.graph.nodes.amp).toBe(before.nodes.amp);
    expect(isOneStep(before)).toBe(true);
  });

  it('turns the knobs of a node back, but not its switches', () => {
    expect(editor.canResetKnobs('amp')).toBe(false);
    editor.setParam('amp', 'gain', 0.9);
    editor.setParam('amp', 'bass_db', 6);
    editor.setParam('amp', 'channel', 2);
    expect(editor.canResetKnobs('amp')).toBe(true);
    const before = editor.graph;
    editor.resetKnobs('amp');
    const { params } = ampRig(cat, defaults()).nodes.amp ?? {};
    expect(editor.graph.nodes.amp?.params).toEqual({ ...params, channel: 2 });
    editor.undo();
    expect(editor.graph).toBe(before);
  });

  it('has no knobs to turn back on a cabinet', () => {
    editor.setParam('cab', 'cabinet', 1);
    expect(editor.knobsOf('cab')).toEqual([]);
    expect(editor.canResetKnobs('cab')).toBe(false);
  });

  it('bypasses several in one step, all but what has no switch', () => {
    const before = editor.graph;
    const { ids, freezes } = editor.switchable(['input', 'gate', 'amp']);
    expect(ids).toEqual(['gate', 'amp']);
    expect(freezes).toBe(false);
    editor.setBypassed(ids, true);
    expect(ids.every((id) => editor.isBypassed(id))).toBe(true);
    expect(isOneStep(before)).toBe(true);
  });

  it('freezes analyzers only when there is nothing else', () => {
    const spectrum = editor.addNode('spectrum', { x: 0, y: 900 }) ?? '';
    expect(editor.switchable([spectrum])).toEqual({ ids: [spectrum], freezes: true });
    expect(editor.switchable([spectrum, 'amp'])).toEqual({ ids: ['amp'], freezes: false });
  });

  it('remembers what was copied last', () => {
    expect(editor.lastCopy).toBeNull();
    editor.selectItems(['amp']);
    const text = editor.copy();
    editor.clearSelection();
    expect(editor.copy()).toBeNull();
    expect(editor.lastCopy).toBe(text);
  });
});

describe('tidy up', () => {
  it('lays the rig out in one row, and is undone in one step', () => {
    editor.tidy();
    const nodes = chain().map((id) => editor.graph.nodes[id]?.x ?? NaN);
    expect(nodes).toEqual([...nodes].sort((a, b) => a - b));
    editor.undo();
    expect(editor.canUndo).toBe(false);
  });
});

describe('link to the engine', () => {
  function fake() {
    return {
      setRig: vi.fn<RigEngine['setRig']>(() => Promise.resolve()),
      setNodeParam: vi.fn<RigEngine['setNodeParam']>(),
      setNodeBypass: vi.fn<RigEngine['setNodeBypass']>(),
    };
  }

  function linkTo(engine: RigEngine, opts: Partial<RigLinkOptions> = {}): RigLink {
    return new RigLink({
      engine,
      cat,
      loadModel: () => Promise.resolve(),
      onError: () => undefined,
      onModelError: () => undefined,
      hasIr: () => false,
      loadIr: () => Promise.resolve(),
      onIrError: () => undefined,
      ...opts,
    });
  }

  /** Lets promises go on. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  describe('with impulse responses', () => {
    const custom = (ir: string) => {
      editor.assign('cab', { ir, fileName: `${ir}.wav` }, { cabinet: CABINET_CUSTOM });
    };
    const cabSent = (engine: ReturnType<typeof fake>) =>
      engine.setRig.mock.lastCall?.[0].nodes.find((n) => n.id === 'cab');

    it('waits until they are loaded, each once', async () => {
      const engine = fake();
      const loadIr = vi.fn(() => Promise.resolve());
      const link = linkTo(engine, { hasIr: () => true, loadIr });
      custom('a');
      link.update(editor.graph);
      expect(engine.setRig).not.toHaveBeenCalled();
      await settle();
      expect(cabSent(engine)).toMatchObject({
        config: { ir: 'a' },
        params: { cabinet: CABINET_CUSTOM },
      });
      // The engine knows no names of files.
      expect(cabSent(engine)?.config).not.toHaveProperty('fileName');
      custom('b');
      link.update(editor.graph);
      await settle();
      custom('a');
      link.update(editor.graph);
      await settle();
      expect(loadIr.mock.calls).toEqual([['a'], ['b']]);
      expect(cabSent(engine)?.config).toEqual({ ir: 'a' });
    });

    it('plays the default cabinet in place of one that is not here, until it is', async () => {
      const engine = fake();
      let isHere = false;
      const link = linkTo(engine, { hasIr: () => isHere });
      custom('a');
      link.update(editor.graph);
      expect(cabSent(engine)?.params).toEqual({ cabinet: 1 });
      expect(editor.graph.nodes.cab?.params.cabinet).toBe(CABINET_CUSTOM);
      isHere = true;
      link.update(editor.graph);
      await settle();
      expect(engine.setNodeParam.mock.calls).toEqual([['cab', 'cabinet', CABINET_CUSTOM]]);
    });

    it('says once that one cannot be loaded, and plays on', async () => {
      const engine = fake();
      const onIrError = vi.fn();
      const loadIr = () => Promise.reject(new Error('it is silent'));
      const link = linkTo(engine, { hasIr: () => true, loadIr, onIrError });
      custom('a');
      link.update(editor.graph);
      await settle();
      link.update(editor.graph);
      await settle();
      expect(onIrError.mock.calls).toEqual([['a', 'it is silent']]);
      expect(cabSent(engine)?.params).toEqual({ cabinet: 1 });
    });
  });

  it('sends graphs only when the patch changes', () => {
    const engine = fake();
    const link = linkTo(engine);
    editor.onChange = () => {
      link.update(editor.graph);
    };
    link.update(editor.graph);
    expect(engine.setRig).toHaveBeenCalledTimes(1);

    editor.setParam('amp', 'gain', 0.9);
    expect(engine.setNodeParam.mock.calls).toEqual([['amp', 'gain', 0.9]]);
    editor.toggleBypass('delay');
    expect(engine.setNodeBypass.mock.calls).toEqual([['delay', true]]);
    // Moving a node, even past its neighbours, selecting, and adding one that is not plugged
    // in make no difference to the sound.
    editor.move(editor.graph, ['gate'], 2000, 0, 'drag');
    editor.tidy();
    editor.selectAll();
    editor.addNode('eq', { x: 0, y: 900 });
    expect(engine.setRig).toHaveBeenCalledTimes(1);
    expect(engine.setNodeParam).toHaveBeenCalledTimes(1);

    editor.disconnect(cableBetween('cab', 'delay'));
    expect(engine.setRig).toHaveBeenCalledTimes(2);
  });

  it('follows undo', () => {
    const engine = fake();
    const link = linkTo(engine);
    link.update(editor.graph);
    editor.setParam('amp', 'gain', 0.9);
    link.update(editor.graph);
    editor.undo();
    link.update(editor.graph);
    expect(engine.setNodeParam.mock.calls.at(-1)).toEqual(['amp', 'gain', 0.5]);
  });

  it('ignores the order nodes are drawn in, for parallel chains', () => {
    const engine = fake();
    const link = linkTo(engine);
    const second = editor.addNode('input', { x: 0, y: 800 }) ?? '';
    const out = editor.addNode('output', { x: 400, y: 800 }) ?? '';
    editor.connect({ id: second, port: 'out' }, { id: out, port: 'in' });
    link.update(editor.graph);
    const before: FlatGraph = flatten(editor.graph, cat);
    editor.move(editor.graph, [second, out], -1600, 0, 'drag');
    expect(flatten(editor.graph, cat).nodes.map((n) => n.id)).not.toEqual(
      before.nodes.map((n) => n.id),
    );
    link.update(editor.graph);
    expect(engine.setRig).toHaveBeenCalledTimes(1);
  });

  it('reports a refused graph and sends the next one whole', async () => {
    const engine = fake();
    engine.setRig.mockRejectedValueOnce(new Error('no'));
    const errors: string[] = [];
    const link = linkTo(engine, { onError: (m) => errors.push(m) });
    link.update(editor.graph);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors).toEqual(['no']);
    editor.setParam('amp', 'gain', 0.9);
    link.update(editor.graph);
    expect(engine.setRig).toHaveBeenCalledTimes(2);
  });

  it('re-patches nothing for a rig that differs in its knobs only', () => {
    const engine = fake();
    const link = linkTo(engine);
    link.update(editor.graph);
    const loud = defaults();
    loud[P.Gain] = 0.9;
    editor.replace(ampRig(cat, loud));
    link.update(editor.graph);
    expect(engine.setRig).toHaveBeenCalledTimes(1);
    expect(engine.setNodeParam.mock.calls).toEqual([['amp', 'gain', expect.closeTo(0.9)]]);
  });

  it('sends a mixer only the levels and pans it has', () => {
    const engine = fake();
    const link = linkTo(engine);
    const mix = editor.addNode('mix', { x: 0, y: 0 }) ?? '';
    editor.connect({ id: 'cab', port: 'out' }, { id: mix, port: 'in' });
    editor.connect({ id: mix, port: 'out' }, { id: 'delay', port: 'in' });
    link.update(editor.graph);
    const sent = engine.setRig.mock.calls[0]?.[0].nodes.find((n) => n.id === mix);
    expect(Object.keys(sent?.params ?? {})).toEqual(['in_db', 'in2_db', 'pan', 'pan2']);
  });

  describe('with a NAM model', () => {
    const model: ModelInfo = {
      id: '0123456789abcdef0123456789abcdef',
      name: 'Plexi',
      gearType: 'amp',
      gearMake: null,
      gearModel: null,
      modeledBy: null,
      inputLevelDbu: null,
      outputLevelDbu: null,
    };
    const type = `nam:${model.id}`;
    const typesSent = (engine: ReturnType<typeof fake>) =>
      engine.setRig.mock.calls.map(([rig]) => rig.nodes.find((n) => n.id === 'amp')?.type);

    beforeEach(() => {
      cat.register(namType(model));
    });
    afterEach(() => {
      cat.unregister(type);
    });

    it('waits until the model is loaded, then sends what the rig is by then', async () => {
      const engine = fake();
      let done: () => void = never;
      const loadModel = vi.fn<RigLinkOptions['loadModel']>(
        () => new Promise((resolve) => (done = resolve)),
      );
      const link = linkTo(engine, { loadModel });
      link.update(editor.graph);
      editor.switchType('amp', type);
      link.update(editor.graph);
      editor.setParam('amp', 'input_db', 6);
      link.update(editor.graph);
      await settle();
      expect(loadModel.mock.calls).toEqual([[model.id]]);
      expect(typesSent(engine)).toEqual(['amp']);
      expect(engine.setNodeParam).not.toHaveBeenCalled();

      done();
      await settle();
      expect(typesSent(engine)).toEqual(['amp', type]);
      const sent = engine.setRig.mock.calls[1]?.[0].nodes.find((n) => n.id === 'amp');
      expect(sent?.params).toEqual({ input_db: 6, output_db: 0 });
      // The engine knows no names.
      expect(sent?.config).toEqual({});

      // Once is enough.
      editor.undo();
      editor.undo();
      link.update(editor.graph);
      editor.redo();
      link.update(editor.graph);
      expect(typesSent(engine)).toEqual(['amp', type, 'amp', type]);
      expect(loadModel).toHaveBeenCalledTimes(1);
    });

    it('does without a model that will not load', async () => {
      const engine = fake();
      const errors: string[][] = [];
      const link = linkTo(engine, {
        loadModel: () => Promise.reject(new Error('gone')),
        onModelError: (...e) => errors.push(e),
      });
      editor.switchType('amp', type);
      link.update(editor.graph);
      await settle();
      expect(errors).toEqual([[model.id, 'gone']]);
      expect(isMissing(cat, editor.graph.nodes.amp ?? never())).toBe(true);
      // Nothing gets past the missing node.
      expect(engine.setRig.mock.calls.map(([rig]) => rig.nodes)).toEqual([[]]);
    });

    it('keeps the name on the node, and only on that', () => {
      editor.switchType('amp', type);
      expect(editor.graph.nodes.amp?.config).toEqual({ name: 'Plexi' });
      const other = { ...model, id: 'f'.repeat(32), name: 'Twin' };
      cat.register(namType(other));
      editor.switchType('amp', `nam:${other.id}`);
      expect(editor.graph.nodes.amp?.config).toEqual({ name: 'Twin' });
      // Elsewhere, where the model is missing.
      const elsewhere = rigCatalogue();
      const g = graphFromDocument(graphToDocument(editor.graph), elsewhere);
      expect(nameOf(elsewhere, g.nodes.amp ?? never())).toBe('Twin');
      expect(Object.keys(g.cables)).toHaveLength(6);
      editor.switchType('amp', 'amp');
      expect(editor.graph.nodes.amp?.config).toEqual({});
      cat.unregister(`nam:${other.id}`);
    });
  });
});

describe('presets', () => {
  it('opens a stored rig in one step, and undo brings the old one back', () => {
    editor.addNode('eq', { x: 0, y: 0 });
    const stored: unknown = JSON.parse(JSON.stringify(graphToDocument(editor.graph)));
    const saved = editor.graph;
    editor.disconnect(cableBetween('amp', 'cab'));
    const before = editor.graph;
    editor.replace(graphFromDocument(stored, cat));
    expect(editor.graph).toEqual(saved);
    editor.undo();
    expect(editor.graph).toBe(before);
  });

  it('changes settings and values of a node in one step', () => {
    const before = editor.graph;
    editor.assign('cab', { ir: 'file-1', fileName: 'V30.wav' }, { cabinet: CABINET_CUSTOM });
    expect(editor.graph.nodes.cab).toMatchObject({
      config: { ir: 'file-1', fileName: 'V30.wav' },
      params: { cabinet: CABINET_CUSTOM },
    });
    editor.undo();
    expect(editor.graph).toBe(before);
  });
});

describe('storage', () => {
  it('keeps the rig, and takes rubbish for none', () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const store = storageRigStore(storage);
    expect(loadRig(store, cat)).toBeNull();
    expect(loadInterfaceDbu(store)).toBeNull();
    saveRig(store, editor.graph);
    saveInterfaceDbu(store, 12.5);
    expect(loadRig(store, cat)).toEqual(editor.graph);
    expect(loadInterfaceDbu(store)).toBe(12.5);
    saveInterfaceDbu(store, null);
    expect(loadInterfaceDbu(store)).toBeNull();
    for (const k of kept.keys()) kept.set(k, '{oops');
    expect(loadRig(store, cat)).toBeNull();
    expect(loadInterfaceDbu(store)).toBeNull();
    expect(loadRig(storageRigStore(undefined), cat)).toBeNull();
  });

  it('moves into the settings file, and then goes by that alone', () => {
    const before = storageRigStore({
      getItem: (k) => (k === 'klirr.interface-dbu' ? '12.5' : kept),
      setItem: () => {
        throw new Error('the storage is left as it was');
      },
    });
    const kept = JSON.stringify(graphToDocument(editor.graph));
    let file: Partial<Record<RigField, unknown>> = {};
    const store = configRigStore(
      () => file,
      (field, value) => {
        // As the native side keeps it.
        file = { ...file, [field]: JSON.parse(JSON.stringify(value)) as unknown };
      },
      before,
    );
    expect(loadRig(store, cat)).toEqual(editor.graph);
    expect(loadInterfaceDbu(store)).toBe(12.5);

    editor.setParam('amp', 'gain', 0.9);
    saveRig(store, editor.graph);
    saveInterfaceDbu(store, null);
    expect(loadRig(store, cat)).toEqual(editor.graph);
    expect(loadInterfaceDbu(store)).toBeNull();
  });

  it('is off unless asked for', () => {
    const on = { getItem: () => 'on' };
    expect(rigEnabled('', undefined)).toBe(false);
    expect(rigEnabled('?rig', undefined)).toBe(true);
    expect(rigEnabled('', on)).toBe(true);
    expect(rigEnabled('?rig=off', on)).toBe(false);
  });
});

describe('stereo', () => {
  const stereoOf = (id: string | null) => editor.graph.nodes[id ?? '']?.config.stereo;

  it('is for analyzers what comes in, so that they do not change the sound', () => {
    const add = (type: string, a: string, b: string) => {
      editor.selectCable(cableBetween(a, b));
      return editor.addNode(type, { x: 0, y: 0 }) ?? never();
    };
    const spectrum = add('spectrum', 'reverb', 'output');
    const level = add('level', 'reverb', spectrum);
    expect([stereoOf(level), stereoOf(spectrum)]).toEqual([false, false]);
    editor.setConfig('reverb', 'stereo', true);
    expect([stereoOf(level), stereoOf(spectrum)]).toEqual([true, true]);
    expect(chain().slice(-4)).toEqual(['reverb', level, spectrum, 'output']);
    editor.undo();
    expect([stereoOf(level), stereoOf(spectrum)]).toEqual([false, false]);
    editor.redo();

    // Unplugged, they stay as they are; behind something else, they go by that.
    editor.disconnect(cableBetween('reverb', level));
    expect([stereoOf(level), stereoOf(spectrum)]).toEqual([true, true]);
    editor.connect({ id: 'cab', port: 'out' }, { id: level, port: 'in' });
    expect([stereoOf(level), stereoOf(spectrum)]).toEqual([false, false]);
  });

  it('is for an analyzer with two inputs what comes into either', () => {
    editor.selectCable(cableBetween('gate', 'amp'));
    const split = editor.addNode('split', { x: 0, y: 0 }) ?? never();
    editor.selectCable(cableBetween('reverb', 'output'));
    const compare = editor.addNode('compare', { x: 0, y: 0 }) ?? never();
    const b = { id: compare, port: 'in2' };
    editor.connect({ id: split, port: 'out_b' }, b);
    expect(stereoOf(compare)).toBe(false);
    editor.setConfig('reverb', 'stereo', true);
    expect(stereoOf(compare)).toBe(true);
    editor.setConfig('reverb', 'stereo', false);
    editor.setConfig(split, 'stereo', true);
    expect(stereoOf(compare)).toBe(true);
    editor.disconnect(cableBetween(split, compare));
    expect(stereoOf(compare)).toBe(false);

    // Switched for another, it stays in its cable.
    editor.switchType(compare, 'level');
    expect(chain().slice(-3)).toEqual(['reverb', compare, 'output']);
  });

  it('reaches analyzers through lanes', () => {
    editor.selectCable(cableBetween('reverb', 'output'));
    const level = editor.addNode('level', { x: 0, y: 0 }) ?? never();
    editor.selectItems([level]);
    editor.group();
    editor.setConfig('reverb', 'stereo', true);
    expect(stereoOf(level)).toBe(true);
  });

  it('goes on in a node that is put into a stereo cable', () => {
    editor.selectCable(cableBetween('delay', 'reverb'));
    expect(stereoOf(editor.addNode('eq', { x: 0, y: 0 }))).toBe(false);
    editor.undo();
    editor.setConfig('delay', 'stereo', true);
    editor.selectCable(cableBetween('delay', 'reverb'));
    expect(stereoOf(editor.addNode('eq', { x: 0, y: 0 }))).toBe(true);
  });

  it('is in a cable whose signal is, through lanes too', () => {
    const carries = (id: string) => {
      const c = editor.graph.cables[id];
      return c && signalChannels(editor.graph, cat, c);
    };
    editor.selectItems(['delay', 'reverb']);
    const lane = editor.group() ?? '';
    const inside = cableBetween('delay', 'reverb');
    const after = cableBetween(lane, 'output');
    expect([inside, after].map(carries)).toEqual([1, 1]);
    editor.setConfig('delay', 'stereo', true);
    expect([inside, after].map(carries)).toEqual([2, 1]); // the reverb is mono
    editor.setConfig('reverb', 'stereo', true);
    expect([inside, after].map(carries)).toEqual([2, 2]);
    expect(carries(cableBetween('cab', lane))).toBe(1);
    // The lane's jacks give it on, whether or not a cable takes it.
    editor.disconnect(after);
    const gives = (port: string, inner = {}) =>
      channelsFrom(editor.graph, cat, { id: lane, port, ...inner });
    expect(gives('in', { inner: true })).toBe(1);
    expect(gives('out')).toBe(2);
  });

  it('keeps the cables when a node switches, and tells the engine what it has then', () => {
    const delay = () => flatten(editor.graph, cat).nodes.find((n) => n.id === 'delay');
    expect(Object.keys(delay()?.params ?? {})).not.toContain('ping_pong');
    editor.setConfig('delay', 'stereo', true);
    editor.setParam('delay', 'ping_pong', 1);
    expect(chain()).toHaveLength(7);
    expect(delay()).toMatchObject({ config: { stereo: true }, params: { ping_pong: 1 } });
    editor.setConfig('delay', 'stereo', false);
    expect(chain()).toHaveLength(7);
    expect(Object.keys(delay()?.params ?? {})).not.toContain('ping_pong');
  });
});

describe('trying presets', () => {
  const rig = (gain: number) => {
    const p = defaults();
    p[P.Gain] = gain;
    return ampRig(cat, p);
  };

  it('makes one step to undo of rigs tried one after the other', () => {
    const own = editor.graph;
    let tried = null;
    for (const gain of [1, 2, 3]) {
      editor.replace(rig(gain), tried);
      tried = editor.graph;
    }
    editor.undo();
    expect(editor.graph).toBe(own);
  });

  it('keeps a rig that was changed after it was tried', () => {
    editor.replace(rig(1));
    const tried = editor.graph;
    editor.disconnect(cableBetween('cab', 'delay'));
    const changed = editor.graph;
    expect(editor.isFrom(tried)).toBe(true);
    editor.replace(rig(2), tried);
    editor.undo();
    expect(editor.graph).toBe(changed);
  });
});
