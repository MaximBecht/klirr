import { describe, expect, it } from 'vitest';
import { P, defaults } from './params';
import {
  MAX_NAME,
  MAX_TAG,
  changePreset,
  cleanName,
  cleanTags,
  deletePreset,
  favouritesFromRaw,
  findPreset,
  loadFavourites,
  loadPresets,
  loadRigPresets,
  presetsFromRaw,
  presetsToRaw,
  rigPresetsFromRaw,
  savePreset,
  saveRigPreset,
  storeFavourites,
  storePresets,
  storeRigPresets,
} from './presets';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

function params(gain: number): number[] {
  const p = defaults();
  p[P.Gain] = gain;
  return p;
}

describe('presets', () => {
  it('cleans names', () => {
    expect(cleanName('  Big   lead \n')).toBe('Big lead');
    expect(cleanName('   ')).toBe('');
    expect(cleanName('x'.repeat(100))).toHaveLength(MAX_NAME);
  });

  it('saves, replaces without regard to case, sorts and deletes', () => {
    let list = savePreset([], 'Lead', params(0.9));
    list = savePreset(list, 'clean', params(0.1));
    list = savePreset(list, 'Crunch 10', params(0.5));
    list = savePreset(list, 'Crunch 2', params(0.4));
    expect(list.map((p) => p.name)).toEqual(['clean', 'Crunch 2', 'Crunch 10', 'Lead']);

    list = savePreset(list, ' LEAD ', params(0.8));
    expect(list).toHaveLength(4);
    expect(findPreset(list, 'lead')).toEqual({ name: 'LEAD', params: params(0.8) });

    list = deletePreset(list, 'Clean');
    expect(list.map((p) => p.name)).toEqual(['Crunch 2', 'Crunch 10', 'LEAD']);
    expect(savePreset(list, '  ', params(0))).toEqual(list);
  });

  it('never saves bypass', () => {
    const p = params(0.7);
    p[P.Bypass] = 1;
    const [saved] = savePreset([], 'x', p);
    expect(saved?.params[P.Bypass]).toBe(0);
    expect(presetsToRaw([{ name: 'x', params: p }])[0]?.params).not.toHaveProperty('bypass');
  });

  it('round-trips through storage', () => {
    const storage = memoryStorage();
    const list = savePreset(savePreset([], 'B', params(0.2)), 'A', params(0.3));
    expect(storePresets(storage, list)).toBe(true);
    expect(loadPresets(storage)).toEqual(list);
    expect(storePresets(undefined, list)).toBe(false);
  });

  it('drops broken entries and fills in missing parameters', () => {
    expect(loadPresets(undefined)).toEqual([]);
    expect(loadPresets(memoryStorage({ 'klirr.presets.v1': '{oops' }))).toEqual([]);
    expect(presetsFromRaw({ name: 'x' })).toEqual([]);
    const list = presetsFromRaw([
      null,
      'Lead',
      { name: '', params: {} },
      { name: 42, params: {} },
      { name: 'Lead', params: { gain: 0.9, channel: 2, bass_db: 'loud', bypass: 1 } },
      { name: 'lead', params: { gain: 0.1 } },
      { name: 'Empty' },
    ]);
    const lead = defaults();
    lead[P.Gain] = 0.9;
    lead[P.Channel] = 2;
    expect(list).toEqual([
      { name: 'Empty', params: defaults() },
      { name: 'Lead', params: lead },
    ]);
  });
});

describe('rig presets', () => {
  const rig = { format: 'klirr.rig', version: 9, nodes: [{ id: 'a' }], later: true };

  it('saves, replaces and deletes by name', () => {
    let list = saveRigPreset([], ' Two   amps ', rig);
    list = saveRigPreset(list, 'Clean', { nodes: [] });
    list = saveRigPreset(list, 'two AMPS', { ...rig, version: 10 });
    expect(list.map((p) => p.name)).toEqual(['Clean', 'two AMPS']);
    expect(findPreset(list, 'Two amps')?.rig).toEqual({ ...rig, version: 10 });
    expect(deletePreset(list, 'TWO amps').map((p) => p.name)).toEqual(['Clean']);
    expect(saveRigPreset(list, '  ', rig)).toEqual(list);
  });

  it('round-trips through storage, rigs as they are', () => {
    const storage = memoryStorage();
    const list = saveRigPreset([], 'Two amps', rig);
    expect(storeRigPresets(storage, list)).toBe(true);
    expect(loadRigPresets(storage)).toEqual(list);
    expect(storeRigPresets(undefined, list)).toBe(false);
    expect(loadRigPresets(undefined)).toEqual([]);
  });

  it('keeps the two kinds apart, also under one name', () => {
    const storage = memoryStorage();
    storeRigPresets(storage, saveRigPreset([], 'Lead', rig));
    storePresets(storage, savePreset(loadPresets(storage), 'Lead', params(0.9)));
    expect(loadRigPresets(storage)).toEqual([{ name: 'Lead', rig }]);
    expect(loadPresets(storage)).toEqual([{ name: 'Lead', params: params(0.9) }]);
  });

  it('drops entries without a rig', () => {
    expect(rigPresetsFromRaw({ name: 'x', rig })).toEqual([]);
    expect(
      rigPresetsFromRaw([
        null,
        { name: '', rig },
        { name: 'Amp', params: {} },
        { name: 'List', rig: [] },
        { name: 'Null', rig: null },
        { name: 'Good', rig },
        { name: 'good', rig: {} },
      ]),
    ).toEqual([{ name: 'Good', rig }]);
  });
});

describe('what is kept with a preset', () => {
  const rig = { nodes: [] };

  it('cleans tags', () => {
    expect(cleanTags(['  big   room ', 'Lead', 'lead', '', '  ', 'Clean'])).toEqual([
      'big room',
      'Clean',
      'Lead',
    ]);
    expect(cleanTags(['x'.repeat(100)])[0]).toHaveLength(MAX_TAG);
    expect(cleanTags(['Take 10', 'Take 2'])).toEqual(['Take 2', 'Take 10']);
  });

  it('stays when it is saved again, unless it is changed', () => {
    let list = saveRigPreset([], 'Lead', rig, { tags: ['live', 'Live', 'A'], saved: 1 });
    expect(list).toEqual([{ name: 'Lead', rig, tags: ['A', 'live'], saved: 1 }]);
    list = changePreset(list, 'Lead', { favourite: true }) ?? [];
    list = saveRigPreset(list, 'LEAD', { nodes: [1] }, { saved: 2 });
    expect(list).toEqual([
      { name: 'LEAD', rig: { nodes: [1] }, tags: ['A', 'live'], favourite: true, saved: 2 },
    ]);
    list = saveRigPreset(list, 'Lead', rig, { tags: [] });
    expect(list).toEqual([{ name: 'Lead', rig, favourite: true, saved: 2 }]);

    const amp = savePreset([], 'Amp', params(0.5), { tags: ['x'] });
    expect(savePreset(amp, 'amp', params(0.6))[0]?.tags).toEqual(['x']);
  });

  it('changes without opening the preset, and never takes the name of another', () => {
    const list = saveRigPreset(saveRigPreset([], 'B', rig, { tags: ['x'] }), 'C', rig);
    expect(changePreset(list, 'b', { name: ' D  d ', tags: ['y'] })).toEqual([
      { name: 'C', rig },
      { name: 'D d', rig, tags: ['y'] },
    ]);
    // Another spelling of its own name is fine.
    expect(changePreset(list, 'B', { name: 'b' })?.map((p) => p.name)).toEqual(['b', 'C']);
    expect(changePreset(list, 'B', { name: 'c' })).toBeNull();
    expect(changePreset(list, 'B', { name: '  ' })).toBeNull();
    expect(changePreset(list, 'nope', { tags: [] })).toBeNull();
    const starred = changePreset(list, 'B', { favourite: true }) ?? [];
    expect(starred[0]).toEqual({ name: 'B', rig, tags: ['x'], favourite: true });
    expect(changePreset(starred, 'B', { favourite: false, tags: [] })).toEqual([
      { name: 'B', rig },
      { name: 'C', rig },
    ]);
  });

  it('round-trips through storage', () => {
    const storage = memoryStorage();
    const notes = { tags: ['a', 'b'], saved: 5 };
    const rigs = changePreset(saveRigPreset([], 'Rig', rig, notes), 'Rig', { favourite: true });
    storeRigPresets(storage, rigs ?? []);
    expect(loadRigPresets(storage)).toEqual([{ name: 'Rig', rig, favourite: true, ...notes }]);
    const amps = savePreset([], 'Amp', params(0.5), notes);
    storePresets(storage, amps);
    expect(loadPresets(storage)).toEqual(amps);
  });

  it('leaves out what is broken in it, and keeps the preset', () => {
    expect(
      rigPresetsFromRaw([
        { name: 'A', rig, tags: 'live', favourite: 1, saved: 'today' },
        { name: 'B', rig, tags: [1, null, ' ok ', 'OK'], favourite: false },
      ]),
    ).toEqual([
      { name: 'A', rig },
      { name: 'B', rig, tags: ['ok'] },
    ]);
  });

  it('has a list of the favourites that come with Klirr', () => {
    const storage = memoryStorage();
    expect(loadFavourites(storage)).toEqual([]);
    expect(storeFavourites(storage, ['klirr:showcase'])).toBe(true);
    expect(loadFavourites(storage)).toEqual(['klirr:showcase']);
    expect(storeFavourites(undefined, [])).toBe(false);
    expect(favouritesFromRaw(['a', 3, 'a', null])).toEqual(['a']);
    expect(favouritesFromRaw({})).toEqual([]);
  });
});
