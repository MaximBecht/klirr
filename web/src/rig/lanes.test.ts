import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bypassedLanes,
  cableAt,
  Catalogue,
  emptyGraph,
  flatten,
  graphFromDocument,
  graphToDocument,
  hasFootswitch,
  intersects,
  itemRect,
  jackPosition,
  liveNodes,
  MAX_LANE_DEPTH,
  signalChannels,
  type Point,
} from '../graph';
import { CABINET_CUSTOM, defaults } from '../params';
import {
  deletePreset,
  findPreset,
  lanesFromRaw,
  loadLanes,
  saveLane,
  storeLanes,
} from '../presets';
import { RIG_TYPES, rigCatalogue, usesLostIr, withoutUnnamedIr } from './catalogue';
import { RigEditor } from './editor';
import { ampRig } from './fixtures.test-util';
import { RigLink } from './link';

const cat = rigCatalogue();
let editor: RigEditor;
let messages: string[];

/** The nodes the user put in, as the engine gets them: without those that switch lanes. */
const unswitched = new Catalogue(RIG_TYPES);
const flat = (e = editor) => flatten(e.graph, unswitched);
/** The rig as it sounds: the nodes by type, in signal order. */
const heard = (e = editor) => flat(e).nodes.map((n) => n.type);
const ALL = ['input', 'gate', 'amp', 'cab', 'delay', 'reverb', 'output'];

const rectOf = (id: string, e = editor) => {
  const r = itemRect(e.graph, cat, id);
  if (!r) throw new Error(id);
  return r;
};
/** A free point inside an open lane. */
const inside = (lane: string): Point => {
  const r = rectOf(lane);
  return { x: r.x + r.w - 8, y: r.y + r.h - 8 };
};
const group = (...ids: string[]): string => {
  editor.selectItems(ids);
  const lane = editor.group();
  if (lane === null) throw new Error(messages.join());
  return lane;
};
const laneOf = (id: string) => editor.graph.nodes[id]?.lane;

beforeEach(() => {
  editor = new RigEditor(cat, ampRig(cat, defaults()));
  messages = [];
  editor.onMessage = (m) => messages.push(m);
});

describe('grouping', () => {
  it('packs the selection into a lane, and undoes it in one step', () => {
    const before = flat();
    const lane = group('gate', 'amp');
    expect(editor.selectedItems).toEqual([lane]);
    expect(editor.graph.lanes[lane]?.jacks.map((j) => j.dir).sort()).toEqual(['in', 'out']);
    expect(flat()).toEqual(before);
    for (const id of ['input', 'cab', 'delay']) {
      expect(intersects(rectOf(id), rectOf(lane))).toBe(false);
    }
    editor.undo();
    expect(editor.canUndo).toBe(false);
  });

  it('dissolves a lane, also a closed one', () => {
    const before = flat();
    const lane = group('gate', 'amp');
    editor.toggleLane(lane);
    editor.ungroup();
    expect(editor.graph.lanes).toEqual({});
    expect(editor.selectedItems.sort()).toEqual(['amp', 'gate']);
    expect(flat()).toEqual(before);
  });

  it('nests, but only so deep, and only what is side by side', () => {
    let lane = group('gate');
    editor.selectItems([lane, 'amp', 'gate']);
    // The gate is in the lane that is selected too: it goes along.
    const outer = editor.group() ?? '';
    expect(editor.graph.lanes[lane]?.parent).toBe(outer);
    expect(laneOf('gate')).toBe(lane);
    editor.selectItems(['gate', 'amp']);
    expect(editor.group()).toBeNull();
    for (let d = 3; d <= MAX_LANE_DEPTH; d++) lane = group('gate');
    expect(heard()).toEqual(ALL);
    editor.selectItems(['gate']);
    expect(editor.group()).toBeNull();
    expect(messages).toEqual([
      'Only what is side by side, in the same lane, can be grouped.',
      `Lanes nest at most ${MAX_LANE_DEPTH} deep.`,
    ]);
    expect(lane).not.toBe(outer);
  });
});

describe('closing', () => {
  it('hides what is inside, keeps the sound, and deselects what is out of sight', () => {
    const lane = group('gate', 'amp');
    editor.selectItems(['gate', 'cab']);
    editor.toggleLane(lane);
    expect(editor.selectedItems).toEqual(['cab']);
    expect(heard()).toEqual(ALL);
    editor.selectAll();
    expect(editor.selectedItems).not.toContain('gate');
    expect(editor.selectedItems).toContain(lane);
  });

  it('leaves the lane’s input where it is', () => {
    const lane = group('gate', 'amp');
    const open = rectOf(lane);
    editor.toggleLane(lane);
    expect(rectOf(lane).x).toBe(open.x);
    expect(rectOf(lane).y).toBe(rectOf('cab').y);
  });
});

describe('dragging', () => {
  it('into a lane and out again, connected as before', () => {
    const lane = group('gate', 'amp');
    editor.selectItems(['cab']);
    const from = editor.graph;
    editor.move(from, ['cab'], -100, 0, 'drag1');
    expect(editor.drop('cab', inside(lane), 'drag1')).toBe(true);
    expect(laneOf('cab')).toBe(lane);
    expect(heard()).toEqual(ALL);
    expect(editor.graph.lanes[lane]?.jacks).toHaveLength(2);
    // One step, with the move.
    editor.undo();
    expect(editor.graph).toBe(from);

    editor.selectItems(['amp']);
    expect(editor.drop('amp', { x: 5000, y: 5000 }, 'drag2')).toBe(true);
    expect(laneOf('amp')).toBeNull();
    expect(heard()).toEqual(ALL);
    editor.undo();
    expect(editor.graph).toBe(from);
  });

  it('out of the middle of a lane and back leaves no jacks behind', () => {
    const lane = group('gate', 'amp', 'cab');
    const jacks = () => editor.graph.lanes[lane]?.jacks;
    const before = jacks();
    editor.selectItems(['amp']);
    editor.drop('amp', { x: 5000, y: 5000 }, 'drag1');
    expect(jacks()).toHaveLength(4);
    expect(heard()).toEqual(ALL);
    editor.drop('amp', inside(lane), 'drag2');
    expect(jacks()).toEqual(before);
    expect(heard()).toEqual(ALL);
  });

  it('within a lane changes no cable, and the lane grows', () => {
    const lane = group('gate', 'amp');
    const before = rectOf(lane);
    editor.selectItems(['amp']);
    editor.move(editor.graph, ['amp'], 160, 64, 'drag');
    editor.drop('amp', inside(lane), 'drag');
    expect(rectOf(lane).w).toBe(before.w + 160);
    expect(rectOf(lane).h).toBe(before.h + 64);
    expect(heard()).toEqual(ALL);
  });

  it('a lane into another, with its contents', () => {
    const a = group('gate');
    const b = group('delay', 'reverb');
    editor.selectItems([a]);
    editor.drop(a, inside(b), 'drag');
    expect(editor.graph.lanes[a]?.parent).toBe(b);
    // Never into itself.
    editor.selectItems([b]);
    expect(editor.dropTarget(inside(a))).toBeNull();
    expect(editor.drop(b, inside(a), 'drag')).toBe(true);
    expect(editor.graph.lanes[b]?.parent).toBeNull();
  });

  it('a lane by something selected inside it moves the lane alone', () => {
    const lane = group('gate', 'amp');
    editor.selectItems([lane, 'gate']);
    const { x } = rectOf('gate');
    editor.move(editor.graph, editor.selectedItems, 0, -320, 'drag');
    editor.drop('gate', { x: 0, y: -2000 }, 'drag');
    expect(laneOf('gate')).toBe(lane);
    expect(rectOf('gate').x).toBe(x);
    expect(heard()).toEqual(ALL);
  });

  it('refuses lanes that would nest too deep', () => {
    let deepest = '';
    for (let d = 0; d < MAX_LANE_DEPTH; d++) deepest = group('gate');
    const other = group('delay');
    expect(editor.drop(other, inside(deepest), 'drag')).toBe(false);
    expect(editor.graph.lanes[other]?.parent).toBeNull();
  });
});

describe('new nodes and lanes', () => {
  it('land in the lane under the pointer', () => {
    const lane = group('gate', 'amp');
    const eq = editor.addNode('eq', inside(lane)) ?? '';
    expect(laneOf(eq)).toBe(lane);
    const r = rectOf(lane);
    expect(rectOf(eq).x + rectOf(eq).w).toBeLessThan(r.x + r.w);
    const inner = editor.addLane(inside(lane)) ?? '';
    expect(editor.graph.lanes[inner]?.parent).toBe(lane);
  });

  it('a lane put into a cable passes the sound on, and a node goes into it', () => {
    const cable = (a: string, b: string) =>
      Object.values(editor.graph.cables).find((c) => c.from.id === a && c.to.id === b)?.id ?? '';
    editor.selectCable(cable('amp', 'cab'));
    const lane = editor.addLane({ x: 0, y: 2000 }) ?? '';
    expect(heard()).toEqual(ALL);
    expect(intersects(rectOf(lane), rectOf('amp'))).toBe(false);
    expect(intersects(rectOf(lane), rectOf('cab'))).toBe(false);
    editor.selectCable(cable(lane, lane));
    const eq = editor.addNode('eq', { x: 0, y: 0 }) ?? '';
    expect(laneOf(eq)).toBe(lane);
    expect(heard()).toEqual(['input', 'gate', 'amp', 'eq', 'cab', 'delay', 'reverb', 'output']);
    // Its place is after the jack, level with it; the lane did not move.
    expect(rectOf(eq).x).toBe(rectOf(lane).x + 96);
  });
});

describe('jacks', () => {
  it('can be added, named and taken away with their cables', () => {
    const lane = group('gate', 'amp');
    editor.addJack(lane, 'out');
    editor.renameJack(lane, 'out2', ' Dry ');
    expect(editor.graph.lanes[lane]?.jacks.at(-1)).toMatchObject({ id: 'out2', label: 'Dry' });
    editor.removeJack(lane, 'in');
    expect(heard()).toEqual([]);
    editor.undo();
    expect(heard()).toEqual(ALL);
  });
});

describe('cables across a lane’s edge', () => {
  const FAR = { x: 5000, y: 5000 };
  const labels = (lane: string) => editor.graph.lanes[lane]?.jacks.map((j) => j.label);

  it('make jacks, which the lane has room for, and which go with them', () => {
    const lane = group('gate');
    for (let i = 2; i <= 8; i++) {
      const from = editor.addNode('eq', inside(lane)) ?? '';
      const to = editor.addNode('eq', FAR) ?? '';
      expect(editor.connect({ id: from, port: 'out' }, { id: to, port: 'in' })).toBe(true);
      expect(labels(lane)?.at(-1)).toBe(`Out ${i}`);
    }
    const r = rectOf(lane);
    const last = jackPosition(editor.graph, cat, { id: lane, port: 'out8' });
    expect(last?.y).toBeLessThan(r.y + r.h);
    const cable = cableAt(editor.graph, { id: lane, port: 'out3' })?.id ?? '';
    editor.disconnect(cable);
    expect(labels(lane)).toContain('Out 3');
    const inner = cableAt(editor.graph, { id: lane, port: 'out3', inner: true })?.id ?? '';
    editor.disconnect(inner);
    expect(labels(lane)).not.toContain('Out 3');
    // Back with the cable.
    editor.undo();
    expect(labels(lane)).toContain('Out 3');
  });

  it('are used for a node added where the cable is let go', () => {
    const lane = group('gate', 'amp');
    const free = editor.addNode('eq', inside(lane)) ?? '';
    const steps = editor.graph;
    const plug = { id: free, port: 'out' };
    expect(editor.crossingsTo(plug, null, FAR, null)).toEqual([{ lane, dir: 'out', jack: null }]);
    const added = editor.addNode('eq', FAR, plug) ?? '';
    expect(laneOf(added)).toBeNull();
    expect(labels(lane)).toContain('Out 2');
    expect(cableAt(editor.graph, { id: added, port: 'in' })?.from).toEqual({
      id: lane,
      port: 'out2',
    });
    editor.undo();
    expect(editor.graph).toBe(steps);
    // And the other way: out there, to something in here.
    const out = editor.addNode('eq', FAR) ?? '';
    const back = editor.addNode('eq', inside(lane), { id: out, port: 'out' }) ?? '';
    expect(laneOf(back)).toBe(lane);
    expect(labels(lane)).toContain('In 2');
  });

  it('that are plugged elsewhere take their jack along', () => {
    const lane = group('gate', 'amp');
    const from = editor.addNode('eq', inside(lane)) ?? '';
    const [a, b] = [editor.addNode('eq', FAR) ?? '', editor.addNode('eq', FAR) ?? ''];
    editor.connect({ id: from, port: 'out' }, { id: a, port: 'in' });
    const inner = cableAt(editor.graph, { id: from, port: 'out' });
    expect(inner?.to).toEqual({ id: lane, port: 'out2', inner: true });
    // The end at the far node moves to another one.
    const outer = cableAt(editor.graph, { id: a, port: 'in' })?.id ?? '';
    editor.connect({ id: lane, port: 'out2' }, { id: b, port: 'in' }, outer);
    expect(labels(lane)).toEqual(['In', 'Out', 'Out 2']);
  });

  it('keep to their side of the lane’s own jacks', () => {
    const lane = group('gate', 'amp');
    const inner = { id: lane, port: 'in', inner: true } as const;
    expect(editor.canReach(inner, FAR)).toBe(false);
    expect(editor.canReach(inner, inside(lane))).toBe(true);
    expect(editor.canConnect(inner, { id: 'delay', port: 'in' })).toBe(false);
  });
});

describe('sizing', () => {
  it('a lane never cuts off what is in it', () => {
    const lane = group('gate', 'amp');
    const before = rectOf(lane);
    editor.resizeLane(lane, 10, 10, 'drag');
    expect(rectOf(lane)).toEqual(before);
    editor.resizeLane(lane, before.w + 103, before.h + 50, 'drag');
    expect(rectOf(lane)).toEqual({ ...before, w: before.w + 96, h: before.h + 48 });
  });
});

describe('copy and paste', () => {
  it('takes lanes into another rig, whole', () => {
    const inner = group('gate');
    const lane = group(inner, 'amp');
    editor.toggleLane(inner);
    editor.selectItems([lane]);
    const text = editor.copy() ?? '';

    const other = new RigEditor(cat, emptyGraph());
    expect(other.paste(text, { x: 100, y: 100 })).toBe(true);
    const lanes = Object.values(other.graph.lanes);
    expect(lanes.map((l) => [l.parent === null, l.collapsed])).toEqual([
      [true, false],
      [false, true],
    ]);
    const [pasted] = other.selectedItems;
    const input = other.addNode('input', { x: 0, y: 2000 }) ?? '';
    const output = other.addNode('output', { x: 900, y: 2000 }) ?? '';
    other.connect({ id: input, port: 'out' }, { id: pasted ?? '', port: 'in' });
    other.connect({ id: pasted ?? '', port: 'out' }, { id: output, port: 'in' });
    expect(heard(other)).toEqual(['input', 'gate', 'amp', 'output']);
    // Into the lane under the pointer, if there is one.
    const at = itemRect(other.graph, cat, pasted ?? '');
    other.paste(text, { x: (at?.x ?? 0) + 8, y: (at?.y ?? 0) + 40 });
    expect(other.graph.lanes[other.selectedItems[0] ?? '']?.parent).toBe(pasted);
  });

  it('duplicates in the same lane', () => {
    const lane = group('gate', 'amp');
    editor.duplicate();
    const [copy] = editor.selectedItems;
    expect(copy).not.toBe(lane);
    expect(editor.graph.lanes[copy ?? '']?.parent).toBeNull();
    editor.selectItems(['gate']);
    editor.duplicate();
    expect(laneOf(editor.selectedItems[0] ?? '')).toBe(lane);
  });

  it('leaves out an impulse response from before they had names', () => {
    editor.setParam('cab', 'cabinet', CABINET_CUSTOM);
    editor.selectItems(['cab']);
    const text = editor.copy() ?? '';
    const other = new RigEditor(cat, emptyGraph());
    other.adapt = withoutUnnamedIr;
    other.paste(text, { x: 0, y: 0 });
    expect(usesLostIr(other.graph, () => false)).toBe(false);
  });
});

describe('the lane library', () => {
  function memory() {
    const kept = new Map<string, string>();
    return {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
  }

  it('keeps lanes, to add to any rig, also into a cable', () => {
    const storage = memory();
    const lane = group('gate', 'amp');
    editor.renameLane(lane, 'Front end');
    const list = saveLane([], 'Front end', editor.storedLane(lane));
    expect(storeLanes(storage, list)).toBe(true);

    const saved = findPreset(loadLanes(storage), 'front END');
    if (!saved) throw new Error();
    const other = new RigEditor(cat, ampRig(cat, defaults()));
    const cable = Object.values(other.graph.cables).find((c) => c.from.id === 'cab');
    other.selectCable(cable?.id ?? '');
    expect(other.addStoredLane(saved.lane, { x: 0, y: 2000 })).toBe(true);
    expect(heard(other)).toEqual([
      'input',
      'gate',
      'amp',
      'cab',
      'gate',
      'amp',
      'delay',
      'reverb',
      'output',
    ]);
    const [added] = other.selectedItems;
    expect(other.graph.lanes[added ?? '']?.name).toBe('Front end');
    other.undo();
    expect(other.canUndo).toBe(false);
    expect(deletePreset(list, 'Front end')).toEqual([]);
  });

  it('survives rubbish', () => {
    expect(lanesFromRaw([{ name: 'A' }, { name: 'B', lane: [] }, null, 7])).toEqual([]);
    expect(editor.addStoredLane({}, { x: 0, y: 0 })).toBe(false);
    expect(editor.addStoredLane({ format: 'klirr.rig-snippet', version: 1 }, { x: 0, y: 0 })).toBe(
      false,
    );
    expect(editor.canUndo).toBe(false);
  });
});

describe('presets', () => {
  it('hold lanes', () => {
    const lane = group('gate', 'amp');
    editor.toggleLane(lane);
    const stored: unknown = JSON.parse(JSON.stringify(graphToDocument(editor.graph)));
    expect(graphFromDocument(stored, cat)).toEqual(editor.graph);
  });
});

describe('the footswitch', () => {
  const can = (lane: string) => {
    const l = editor.graph.lanes[lane];
    return l !== undefined && hasFootswitch(editor.graph, cat, l);
  };
  const sent = (id: string) => flatten(editor.graph, cat).nodes.find((n) => n.id === id);
  const cables = () =>
    flatten(editor.graph, cat).cables.map(
      ({ from, to }) => `${from.node}.${from.port} > ${to.node}.${to.port}`,
    );
  const cableInto = (id: string) => cableAt(editor.graph, { id, port: 'in' })?.id ?? '';

  it('sends the signal through the lane, or past it', () => {
    const lane = group('gate', 'amp');
    expect(can(lane)).toBe(true);
    const split = `${lane}/split`;
    const join = `${lane}/join`;
    const wired = cables();
    expect(wired).toEqual(
      expect.arrayContaining([
        `input.out > ${split}.in`,
        `${split}.out_a > gate.in`,
        'gate.out > amp.in',
        `amp.out > ${join}.in`,
        `${split}.out_b > ${join}.in2`,
        `${join}.out > cab.in`,
      ]),
    );
    expect(sent(split)?.params.mode).toBe(0);
    editor.toggleBypass(lane);
    expect(sent(split)?.params.mode).toBe(1);
    expect(cables()).toEqual(wired);
    editor.undo();
    expect(editor.graph.lanes[lane]?.bypass).toBe(false);
  });

  it('re-patches nothing', () => {
    const engine = {
      setRig: vi.fn(() => Promise.resolve()),
      setNodeParam: vi.fn(),
      setNodeBypass: vi.fn(),
    };
    const link = new RigLink({
      engine,
      cat,
      loadModel: () => Promise.resolve(),
      onError: () => undefined,
      onModelError: () => undefined,
      hasIr: () => false,
      loadIr: () => Promise.resolve(),
      onIrError: () => undefined,
    });
    const lane = group('gate', 'amp');
    link.update(editor.graph);
    editor.toggleBypass(lane);
    link.update(editor.graph);
    editor.setCutOff(lane, true);
    link.update(editor.graph);
    expect(engine.setRig).toHaveBeenCalledTimes(1);
    expect(engine.setNodeParam.mock.calls).toEqual([[`${lane}/split`, 'mode', 1]]);
    expect(engine.setNodeBypass.mock.calls).toEqual([
      ['gate', true],
      ['amp', true],
    ]);
  });

  it('cuts off echoes by bypassing what is inside, which keeps its own switches', () => {
    const inner = group('delay');
    editor.selectItems([inner, 'reverb']);
    const lane = editor.group() ?? '';
    const bypassed = () =>
      flatten(editor.graph, cat)
        .nodes.filter((n) => n.bypass)
        .map((n) => n.id);
    editor.setCutOff(lane, true);
    expect(bypassed()).toEqual([]);
    editor.toggleBypass(lane);
    expect(bypassed().sort()).toEqual(['delay', 'reverb']);
    expect(editor.graph.nodes.delay?.bypass).toBe(false);
    editor.setCutOff(lane, false);
    expect(bypassed()).toEqual([]);
    expect(bypassedLanes(editor.graph, cat)).toEqual(new Set([lane, inner]));
  });

  it('is there for one way in and one way out', () => {
    const lane = group('gate', 'amp');
    editor.toggleBypass(lane);
    editor.addJack(lane, 'out');
    expect(can(lane)).toBe(false);
    expect(sent(`${lane}/split`)).toBeUndefined();
    expect(bypassedLanes(editor.graph, cat).size).toBe(0);
    editor.removeSpareJacks(lane);
    expect(can(lane)).toBe(true);
    // Nor for a lane with nothing in it, or with the way out of the rig.
    expect(can(editor.addLane({ x: 0, y: 2000 }) ?? '')).toBe(false);
    const end = group('output');
    editor.addJack(end, 'out');
    expect(can(end)).toBe(false);
  });

  it('works for lanes in lanes, and next to each other', () => {
    const a = group('gate');
    const b = group('amp');
    editor.selectItems([a, b]);
    const outer = editor.group() ?? '';
    expect(heard()).toEqual(ALL);
    expect(cables()).toEqual(
      expect.arrayContaining([
        `input.out > ${outer}/split.in`,
        `${outer}/split.out_a > ${a}/split.in`,
        `${a}/join.out > ${b}/split.in`,
        `${b}/join.out > ${outer}/join.in`,
        `${outer}/join.out > cab.in`,
      ]),
    );
  });

  it('gets the signal past a lane that lets none through', () => {
    const lane = group('gate', 'amp');
    editor.disconnect(cableInto('amp'));
    expect(liveNodes(editor.graph, cat).has('cab')).toBe(false);
    editor.toggleBypass(lane);
    expect(liveNodes(editor.graph, cat).has('cab')).toBe(true);
    // Also if that lane is in another.
    editor.selectItems([lane]);
    const outer = editor.group() ?? '';
    expect(editor.graph.lanes[outer]?.bypass).toBe(false);
    expect(liveNodes(editor.graph, cat).has('cab')).toBe(true);
  });

  describe('of a lane that is mono, with a stereo signal into it', () => {
    let overdrive: string;
    const add = (type: string, before = 'output') => {
      editor.selectCable(cableAt(editor.graph, { id: before, port: 'in' })?.id ?? '');
      const id = editor.addNode(type, { x: 0, y: 0 });
      if (id === null) throw new Error(messages.join());
      return id;
    };
    const isStereo = (id: string) => sent(id)?.config.stereo;
    /** What the cable into a node is drawn as. */
    const into = (id: string) => {
      const cable = cableAt(editor.graph, { id, port: 'in' });
      return cable && signalChannels(editor.graph, cat, cable);
    };

    beforeEach(() => {
      editor.setConfig('reverb', 'stereo', true);
      overdrive = add('overdrive');
    });

    it('keeps it in stereo through analyzers behind it', () => {
      const spectrum = add('spectrum');
      const level = add('level', spectrum);
      const stereo = () => [level, spectrum].map(isStereo);
      expect(stereo()).toEqual([false, false]);
      // Now the stereo signal can go past the overdrive.
      const lane = group(overdrive);
      expect(stereo()).toEqual([true, true]);
      editor.toggleBypass(lane);
      expect(stereo()).toEqual([true, true]);
      editor.setConfig('reverb', 'stereo', false);
      expect(stereo()).toEqual([false, false]);
    });

    it('keeps it in stereo through what is put behind it', () => {
      expect(into('output')).toBe(1);
      const lane = group(overdrive);
      for (const bypass of [false, true]) {
        expect(editor.graph.lanes[lane]?.bypass).toBe(bypass);
        expect(into('output')).toBe(2);
        for (const type of ['eq', 'compressor', 'tremolo']) {
          expect(isStereo(add(type))).toBe(true);
          editor.undo();
        }
        editor.toggleBypass(lane);
      }
      // Also when it has a cable only after that.
      editor.disconnect(cableInto('output'));
      const out = editor.graph.lanes[lane]?.jacks.find((jack) => jack.dir === 'out')?.id ?? '';
      const from = { id: lane, port: out };
      const eq = editor.addNode('eq', { x: 2000, y: 0 }, from) ?? '';
      expect(editor.graph.nodes[eq]?.config.stereo).toBe(true);
    });

    it('keeps it in stereo through more lanes', () => {
      const inner = group(overdrive);
      editor.selectItems([inner]);
      const outer = editor.group() ?? '';
      const second = group(add('overdrive'));
      expect(into('output')).toBe(2);
      for (const lane of [inner, outer, second]) {
        expect([isStereo(`${lane}/split`), isStereo(`${lane}/join`)]).toEqual([true, true]);
      }
      editor.setConfig('reverb', 'stereo', false);
      expect(into('output')).toBe(1);
      for (const lane of [inner, outer, second]) {
        expect([isStereo(`${lane}/split`), isStereo(`${lane}/join`)]).toEqual([false, false]);
      }
    });

    it('is mono behind one that has none', () => {
      const lane = group(overdrive);
      editor.addJack(lane, 'out');
      expect(can(lane)).toBe(false);
      expect(into('output')).toBe(1);
    });
  });

  it('keeps stereo in stereo', () => {
    const config = (id: string) => sent(id)?.config.stereo;
    for (const id of ['delay', 'reverb']) editor.setConfig(id, 'stereo', true);
    const first = group('delay');
    const second = group('reverb');
    expect(config(`${first}/split`)).toBe(false);
    expect(config(`${first}/join`)).toBe(true);
    expect(config(`${second}/split`)).toBe(true);
    expect(config(`${second}/join`)).toBe(true);
    // Past a lane whose own way is mono, too.
    editor.setConfig('reverb', 'stereo', false);
    expect(config(`${second}/join`)).toBe(true);
  });

  it('is kept, and a lane from before there was one is on', () => {
    const lane = group('gate', 'amp');
    editor.toggleBypass(lane);
    editor.setCutOff(lane, true);
    const stored: unknown = JSON.parse(JSON.stringify(graphToDocument(editor.graph)));
    expect(graphFromDocument(stored, cat).lanes[lane]).toMatchObject({
      bypass: true,
      cutOff: true,
    });
    const old = JSON.stringify(stored).replace(/"(bypass|cutOff)":(true|false),/g, '');
    expect(graphFromDocument(JSON.parse(old), cat).lanes[lane]).toMatchObject({
      bypass: false,
      cutOff: false,
    });
  });
});
