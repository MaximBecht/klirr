import { describe, expect, it } from 'vitest';
import { modelInfo } from '../models/types';
import { CABINET_CUSTOM } from '../params';
import {
  duration,
  fileOf,
  fileSize,
  filesOf,
  findAssets,
  foldersOf,
  listAssets,
  NO_FILTER,
  settingOf,
  type AssetFilter,
  type Inventory,
} from './library';
import type { SoundFile } from './sounds';
import { NO_TAG } from './tags';

const id = (c: string) => c.repeat(32);
const amp = (c: string, name = '') => ({ type: `nam:${id(c)}`, config: { name } });
const cab = (c: string, fileName = '', cabinet = CABINET_CUSTOM) => ({
  type: 'cab',
  params: { cabinet },
  config: { ir: `file-${id(c)}`, fileName },
});
const player = (sample: string, fileName = '') => ({
  type: 'player',
  config: { sample, fileName },
});
const sound = (kind: SoundFile['kind'], c: string, name: string): SoundFile => ({
  id: id(c),
  kind,
  name,
  size: 48_000,
  seconds: kind === 'ir' ? 0.5 : 65,
});
const plexi = modelInfo({ id: id('a'), name: 'Plexi', gearMake: 'Marshall', gearType: 'amp' });
if (!plexi) throw new Error('no model');

const EMPTY: Inventory = {
  models: [],
  sounds: [],
  riffs: [],
  presets: [],
  lanes: [],
  builtIn: { rigs: [], lanes: [] },
  rig: [],
  tags: new Map(),
  favourites: [],
};
const ALL: AssetFilter = NO_FILTER;

describe('the files a node plays', () => {
  it('are models, impulse responses and samples', () => {
    expect(fileOf(amp('a', 'Plexi'))).toEqual({ kind: 'nam', id: id('a'), name: 'Plexi' });
    expect(fileOf(cab('b', 'V30.wav'))).toEqual({ kind: 'ir', id: id('b'), name: 'V30.wav' });
    expect(fileOf(player(`file-${id('c')}`))).toEqual({ kind: 'sample', id: id('c'), name: '' });
  });

  it('are none for what is built in, or broken', () => {
    const others = [
      cab('b', '', 1),
      player(''),
      player('riff-blues'),
      { type: 'delay' },
      { type: 'cab', params: { cabinet: CABINET_CUSTOM } },
      { type: 5, config: null },
      null,
      'cab',
    ];
    for (const n of others) expect(fileOf(n)).toBeNull();
  });

  it('are listed once', () => {
    expect(filesOf([amp('a'), amp('a'), cab('a')])).toHaveLength(2);
  });
});

describe('the library', () => {
  it('has what is built in, by kind and name', () => {
    const riffs = [
      { key: 'riff-b', name: 'Blues' },
      { key: 'riff-a', name: 'Arpeggio' },
    ];
    const list = listAssets({ ...EMPTY, riffs });
    expect(list.map((a) => [a.kind, a.id, a.name])).toEqual([
      ['ir', '1', '1×12 combo'],
      ['ir', '2', '4×12 stack'],
      ['sample', 'riff-a', 'Arpeggio'],
      ['sample', 'riff-b', 'Blues'],
    ]);
    expect(new Set(list.map((a) => a.place))).toEqual(new Set(['built-in']));
  });

  it('tells the lanes and rigs that come with Klirr from those of the user', () => {
    const wide = { key: 'wide', name: 'Wide', about: 'Two amps' };
    const list = listAssets({
      ...EMPTY,
      lanes: [{ name: 'Wide', lane: {} }],
      builtIn: { rigs: [{ key: 'show', name: 'Show', about: 'All of it' }], lanes: [wide] },
    }).filter((a) => a.kind === 'lane' || a.kind === 'preset');
    expect(list.map((a) => [a.kind, a.id, a.place])).toEqual([
      ['preset', 'klirr:show', 'built-in'],
      ['lane', 'Wide', 'here'],
      ['lane', 'klirr:wide', 'built-in'],
    ]);
    expect(list[2]).toMatchObject({ about: 'Lane · Built in', facts: [['About', 'Two amps']] });
    expect(findAssets(list, { ...ALL, kind: 'lane', place: 'built-in' })).toHaveLength(1);
  });

  it('knows what uses a file, and which files are missing', () => {
    const list = listAssets({
      ...EMPTY,
      models: [plexi],
      sounds: [sound('ir', 'b', 'V30.wav')],
      rig: filesOf([amp('a')]),
      presets: [
        { kind: 'rig', name: 'Lead', rig: { nodes: [amp('a'), cab('c', 'Greenback.wav')] } },
        { kind: 'rig', name: 'Broken', rig: { nodes: 'none' } },
        { kind: 'amp', name: 'Lead' },
      ],
      lanes: [{ name: 'Wet', lane: { nodes: [cab('b'), cab('c')] } }],
    });
    const get = (kind: string, i: string) => list.find((a) => a.kind === kind && a.id === i);
    expect(get('nam', id('a'))).toMatchObject({
      place: 'here',
      usedIn: ['This rig', 'Preset Lead'],
    });
    expect(get('ir', id('b'))).toMatchObject({ place: 'here', usedIn: ['Lane Wet'] });
    expect(get('ir', id('c'))).toMatchObject({
      name: 'Greenback.wav',
      place: 'missing',
      usedIn: ['Preset Lead', 'Lane Wet'],
    });
    expect(get('preset', 'rig:Lead')).toMatchObject({
      about: 'Rig · 1 file missing',
      facts: [['Plays', 'Plexi, Greenback.wav (not here)']],
    });
    expect(get('preset', 'rig:Broken')).toMatchObject({ about: 'Rig', facts: [] });
    expect(get('preset', 'amp:Lead')).toMatchObject({ about: 'Amp preset' });
    expect(get('lane', 'Wet')).toMatchObject({ about: 'Lane · 1 file missing' });
  });

  it('is searched by words, kind and place', () => {
    const list = listAssets({
      ...EMPTY,
      models: [plexi],
      sounds: [sound('sample', 'b', 'Plexi take.wav')],
      rig: filesOf([cab('c', 'Lost.wav')]),
    });
    const names = (filter: Partial<AssetFilter>) =>
      findAssets(list, { ...ALL, ...filter }).map((a) => a.name);
    expect(names({})).toHaveLength(list.length);
    expect(names({ text: 'plexi' })).toEqual(['Plexi', 'Plexi take.wav']);
    expect(names({ text: 'marsh' })).toEqual(['Plexi']);
    expect(names({ text: 'plexi', kind: 'sample' })).toEqual(['Plexi take.wav']);
    expect(names({ place: 'missing' })).toEqual(['Lost.wav']);
  });

  it('says what a node has in its settings', () => {
    expect(settingOf({ id: 'riff-a', place: 'built-in' })).toBe('riff-a');
    expect(settingOf({ id: id('a'), place: 'here' })).toBe(`file-${id('a')}`);
  });

  it('writes lengths and sizes short', () => {
    expect([0.046, 2.5, 59, 65, 599.6].map(duration)).toEqual([
      '0.05 s',
      '2.5 s',
      '59 s',
      '1:05',
      '10:00',
    ]);
    expect([10, 123_000, 5_000_000].map(fileSize)).toEqual(['1 KB', '120 KB', '4.8 MB']);
  });
});

describe('tags and folders', () => {
  const file = (c: string, name: string, folder?: string): SoundFile => ({
    ...sound('ir', c, name),
    ...(folder !== undefined && { folder }),
  });
  const assets = listAssets({
    ...EMPTY,
    models: [{ ...plexi, folder: 'Amps/British' }],
    sounds: [file('b', 'V30.wav', 'IRs'), file('c', 'Room.wav'), file('d', 'Old.wav', 'IRs 2')],
    presets: [{ kind: 'rig', name: 'Mine', tags: ['Live', ' live', 'loud'] }],
    lanes: [{ name: 'Lead', lane: {} }],
    builtIn: {
      rigs: [{ key: 'a', name: 'Clear', about: '', style: 'Clean' }],
      lanes: [{ key: 'b', name: 'Wide', about: '' }],
    },
    rig: [{ kind: 'sample', id: id('e'), name: 'Lost.wav' }],
    tags: new Map([
      [`nam:${id('a')}`, ['Loud', 'Metal']],
      [`ir:${id('b')}`, ['Metal']],
      [`sample:${id('e')}`, ['Riff']],
      ['lane:Lead', ['Loud']],
      ['lane:klirr:b', ['Loud']],
      ['preset:rig:Mine', ['Not from here']],
    ]),
  });
  const names = (filter: Partial<AssetFilter>, held?: ReadonlySet<string>) =>
    findAssets(assets, { ...ALL, ...filter }, held).map((a) => a.name);

  it('are known of each asset, and a preset has its own', () => {
    const tags = Object.fromEntries(assets.map((a) => [a.name, a.tags]));
    expect(tags).toMatchObject({
      Plexi: ['Loud', 'Metal'],
      'V30.wav': ['Metal'],
      'Room.wav': [],
      'Lost.wav': ['Riff'],
      Lead: ['Loud'],
      Wide: ['Loud'],
      Mine: ['Live', 'loud'],
      Clear: ['Clean'],
    });
  });

  it('have the star of presets among them', () => {
    const starred = listAssets({
      ...EMPTY,
      presets: [
        { kind: 'rig', name: 'Mine', tags: ['Live'], favourite: true },
        { kind: 'rig', name: 'Other' },
      ],
      builtIn: {
        rigs: [
          { key: 'a', name: 'Clear', about: '', style: 'Clean' },
          { key: 'b', name: 'Loud', about: '', style: 'Lead' },
        ],
        lanes: [],
      },
      favourites: ['klirr:b'],
    });
    const found = findAssets(starred, { ...ALL, tags: ['Favourite'] });
    expect(found.map((a) => a.name)).toEqual(['Loud', 'Mine']);
  });

  it('filter, together with the rest', () => {
    expect(names({ tags: ['loud'] })).toEqual(['Plexi', 'Mine', 'Lead', 'Wide']);
    expect(names({ tags: ['Loud', 'Metal'] })).toEqual(['Plexi']);
    expect(names({ tags: ['Loud'], kind: 'lane', text: 'wi' })).toEqual(['Wide']);
    expect(names({ tags: [NO_TAG], kind: 'ir', place: 'here' })).toEqual(['Old.wav', 'Room.wav']);
    // The search finds them, too.
    expect(names({ text: 'metal' })).toEqual(['Plexi', 'V30.wav']);
    expect(names({ text: 'british' })).toEqual(['Plexi']);
  });

  it('let what was just tagged stay', () => {
    const held = new Set([`ir:${id('b')}`]);
    expect(names({ tags: [NO_TAG], kind: 'ir', place: 'here' }, held)).toContain('V30.wav');
    expect(names({ tags: [NO_TAG], kind: 'nam' }, held)).toEqual([]);
  });

  it('have the folders around them, and what is in those', () => {
    expect(foldersOf(assets)).toEqual(['Amps', 'Amps/British', 'IRs', 'IRs 2']);
    expect(names({ folder: 'Amps' })).toEqual(['Plexi']);
    expect(names({ folder: 'IRs' })).toEqual(['V30.wav']);
    expect(foldersOf([])).toEqual([]);
  });
});
