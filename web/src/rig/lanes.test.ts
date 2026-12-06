import { beforeEach, describe, expect, it } from 'vitest';
import {
  emptyGraph,
  flatten,
  graphFromDocument,
  graphToDocument,
  intersects,
  itemRect,
  MAX_LANE_DEPTH,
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
import { defaultRig, rigCatalogue, usesCustomIr, withoutCustomIr } from './catalogue';
import { RigEditor } from './editor';

const cat = rigCatalogue();
let editor: RigEditor;
let messages: string[];

/** The rig as it sounds: the nodes by type, in signal order. */
const heard = (e = editor) => flatten(e.graph, cat).nodes.map((n) => n.type);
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
  editor = new RigEditor(cat, defaultRig(cat, defaults()));
  messages = [];
  editor.onMessage = (m) => messages.push(m);
});

describe('grouping', () => {
  it('packs the selection into a lane, and undoes it in one step', () => {
    const before = flatten(editor.graph, cat);
    const lane = group('gate', 'amp');
    expect(editor.selectedItems).toEqual([lane]);
    expect(editor.graph.lanes[lane]?.jacks.map((j) => j.dir).sort()).toEqual(['in', 'out']);
    expect(flatten(editor.graph, cat)).toEqual(before);
    for (const id of ['input', 'cab', 'delay']) {
      expect(intersects(rectOf(id), rectOf(lane))).toBe(false);
    }
    editor.undo();
    expect(editor.canUndo).toBe(false);
  });

  it('dissolves a lane, also a closed one', () => {
    const before = flatten(editor.graph, cat);
    const lane = group('gate', 'amp');
    editor.toggleLane(lane);
    editor.ungroup();
    expect(editor.graph.lanes).toEqual({});
    expect(editor.selectedItems.sort()).toEqual(['amp', 'gate']);
    expect(flatten(editor.graph, cat)).toEqual(before);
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
  it('into a lane and out again, with the cables that cross its edge coming out', () => {
    const lane = group('gate', 'amp');
    editor.selectItems(['cab']);
    const from = editor.graph;
    editor.move(from, ['cab'], -100, 0, 'drag1');
    expect(editor.drop('cab', inside(lane), 'drag1')).toBe(true);
    expect(laneOf('cab')).toBe(lane);
    expect(messages).toEqual(['2 cables came out at the lane’s edge. Plug in through its jacks.']);
    // One step, with the move.
    editor.undo();
    expect(editor.graph).toBe(from);

    editor.selectItems(['amp']);
    expect(editor.drop('amp', { x: 5000, y: 5000 }, 'drag2')).toBe(true);
    expect(laneOf('amp')).toBeNull();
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

  it('leaves out an impulse response that is not here', () => {
    editor.setParam('cab', 'cabinet', CABINET_CUSTOM);
    editor.selectItems(['cab']);
    const text = editor.copy() ?? '';
    const other = new RigEditor(cat, emptyGraph());
    other.adapt = withoutCustomIr;
    other.paste(text, { x: 0, y: 0 });
    expect(usesCustomIr(other.graph)).toBe(false);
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
    const other = new RigEditor(cat, defaultRig(cat, defaults()));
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
