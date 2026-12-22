// What the user has to build rigs from, whatever it is: NAM models, cabinets, samples, presets
// and lanes, in one list. Pure: where the files are kept is the business of the stores
// (`sounds.ts`, `models/types.ts`), and the list is shown by `panel.ts`.

import type { GraphNode } from '../graph';
import { describe, NAM_PREFIX, type ModelInfo } from '../models/types';
import { CABINET_CUSTOM, CABINET_NAMES } from '../params';
import { search } from '../rig/search';
import { soundKey, type SoundFile } from './sounds';

export type AssetKind = 'nam' | 'ir' | 'sample' | 'preset' | 'lane';

/**
 * Where an asset is: part of Klirr, on this computer, or nowhere to be found although something
 * uses it. (What a source on the internet offers would be one more.)
 */
export type Place = 'built-in' | 'here' | 'missing';

export interface Asset {
  kind: AssetKind;
  /**
   * One of its kind has it: a file's id, the number of a built-in cabinet, the key of a riff, the
   * name of a lane, or of a preset with `rig:` or `amp:` in front. A lane or a rig that comes with
   * Klirr has its key, with `klirr:` in front.
   */
  id: string;
  name: string;
  place: Place;
  /** What there is to say about it in a few words. */
  about: string;
  /** The rest that is known, by what it is. */
  facts: readonly (readonly [string, string])[];
  /** What uses it: this rig, presets, lanes. */
  usedIn: readonly string[];
}

export const KIND_NAMES: Readonly<Record<AssetKind, string>> = {
  nam: 'NAM models',
  ir: 'Cabinets',
  sample: 'Samples',
  preset: 'Presets',
  lane: 'Lanes',
};

export const PLACE_NAMES: Readonly<Record<Place, string>> = {
  'built-in': 'Comes with Klirr',
  here: 'On this computer',
  missing: 'Not here',
};

/** A file that a node plays. */
export interface FileRef {
  kind: 'nam' | 'ir' | 'sample';
  id: string;
  /** The name it had when it was chosen; may be empty. */
  name: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** The id in a node's setting for a file; null if it is for something else. */
const fileId = (setting: unknown) => /^file-([0-9a-f]{32})$/.exec(text(setting))?.[1] ?? null;

/** The file that a node plays, if it plays one. `raw` is a node, or a stored one, unchecked. */
export function fileOf(raw: unknown): FileRef | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { type, params, config } = raw as Partial<GraphNode>;
  if (text(type).startsWith(NAM_PREFIX)) {
    return { kind: 'nam', id: text(type).slice(NAM_PREFIX.length), name: text(config?.name) };
  }
  const isIr = type === 'cab' && params?.cabinet === CABINET_CUSTOM;
  const id = isIr ? fileId(config?.ir) : type === 'player' ? fileId(config?.sample) : null;
  return id === null ? null : { kind: isIr ? 'ir' : 'sample', id, name: text(config?.fileName) };
}

const refKey = ({ kind, id }: Pick<FileRef, 'id'> & { kind: AssetKind }) => `${kind}:${id}`;

/** The files that nodes play, each once. */
export function filesOf(nodes: Iterable<unknown>): FileRef[] {
  const refs = new Map<string, FileRef>();
  for (const n of nodes) {
    const ref = fileOf(n);
    if (ref && !refs.has(refKey(ref))) refs.set(refKey(ref), ref);
  }
  return [...refs.values()];
}

/** By stored rig or lane, which never changes but is replaced: reading them all takes a while. */
const known = new WeakMap<object, FileRef[]>();

/** The files that a stored rig or lane plays. */
function filesOfStored(stored: object): FileRef[] {
  let refs = known.get(stored);
  if (!refs) {
    const { nodes } = stored as { nodes?: unknown };
    refs = filesOf(Array.isArray(nodes) ? (nodes as unknown[]) : []);
    known.set(stored, refs);
  }
  return refs;
}

export interface StoredPreset {
  kind: 'rig' | 'amp';
  name: string;
  /** The rig, as it is stored; an amp preset has none. */
  rig?: object;
  /** The user's tags for it. */
  tags?: readonly string[];
}

/** A lane or a rig that comes with Klirr. */
export interface BuiltIn {
  key: string;
  name: string;
  about: string;
}

export interface Inventory {
  models: readonly ModelInfo[];
  sounds: readonly SoundFile[];
  /** The samples that come with Klirr. */
  riffs: readonly { key: string; name: string }[];
  presets: readonly StoredPreset[];
  lanes: readonly { name: string; lane: object }[];
  /** What comes with Klirr of these two. */
  builtIn: { rigs: readonly BuiltIn[]; lanes: readonly BuiltIn[] };
  /** The files that the rig on the canvas plays. */
  rig: readonly FileRef[];
}

/** The id of the asset that a built-in lane or rig is. */
export const builtInId = ({ key }: Pick<BuiltIn, 'key'>) => `klirr:${key}`;

/** Everything there is, and what is missing, by kind and then by name. */
export function listAssets(inv: Inventory): Asset[] {
  const users = new Map<string, string[]>();
  const names = new Map<string, FileRef>();
  const use = (refs: readonly FileRef[], user: string) => {
    for (const ref of refs) {
      const key = refKey(ref);
      users.set(key, [...(users.get(key) ?? []), user]);
      if (!names.get(key)?.name) names.set(key, ref);
    }
  };
  use(inv.rig, 'This rig');
  for (const p of inv.presets) if (p.rig) use(filesOfStored(p.rig), `Preset ${p.name}`);
  for (const l of inv.lanes) use(filesOfStored(l.lane), `Lane ${l.name}`);

  const here = new Map<string, Asset>();
  const add = (asset: Omit<Asset, 'usedIn'>) => {
    here.set(refKey(asset), { ...asset, usedIn: users.get(refKey(asset)) ?? [] });
  };
  const builtIn = { place: 'built-in', about: 'Built in', facts: [] } as const;

  for (const m of inv.models) {
    add({ kind: 'nam', id: m.id, name: m.name, place: 'here', about: describe(m), facts: [] });
  }
  CABINET_NAMES.forEach((name, i) => {
    // Not "Off", nor the one that stands for the files.
    if (i > 0 && i !== CABINET_CUSTOM) add({ ...builtIn, kind: 'ir', id: String(i), name });
  });
  for (const r of inv.riffs) add({ ...builtIn, kind: 'sample', id: r.key, name: r.name });
  for (const f of inv.sounds) {
    const about = [f.seconds === null ? '' : duration(f.seconds), fileSize(f.size)]
      .filter((t) => t !== '')
      .join(' · ');
    add({ kind: f.kind, id: f.id, name: f.name, place: 'here', about, facts: [] });
  }

  /** What a stored rig or lane needs, and whether that is here. */
  const needs = (refs: readonly FileRef[]) => {
    const lost = refs.filter((r) => !here.has(refKey(r))).length;
    const list = refs.map((r) => {
      const file = here.get(refKey(r));
      return file ? file.name : `${r.name || 'a file'} (not here)`;
    });
    return {
      lost: lost === 0 ? [] : [lost === 1 ? '1 file missing' : `${lost} files missing`],
      facts: list.length > 0 ? ([['Plays', list.join(', ')]] as const) : [],
    };
  };
  const ready =
    (kind: 'preset' | 'lane', what: string) =>
    (b: BuiltIn): Asset => ({
      ...{ kind, id: builtInId(b), name: b.name, place: 'built-in', about: `${what} · Built in` },
      ...{ facts: [['About', b.about]], usedIn: [] },
    });
  const stored: Asset[] = [
    ...inv.builtIn.rigs.map(ready('preset', 'Rig')),
    ...inv.builtIn.lanes.map(ready('lane', 'Lane')),
    ...inv.presets.map((p): Asset => {
      const { lost, facts } = needs(p.rig ? filesOfStored(p.rig) : []);
      const about = [p.kind === 'rig' ? 'Rig' : 'Amp preset', ...lost].join(' · ');
      const id = `${p.kind}:${p.name}`;
      return { kind: 'preset', id, name: p.name, place: 'here', about, facts, usedIn: [] };
    }),
    ...inv.lanes.map((l): Asset => {
      const { lost, facts } = needs(filesOfStored(l.lane));
      const about = ['Lane', ...lost].join(' · ');
      return { kind: 'lane', id: l.name, name: l.name, place: 'here', about, facts, usedIn: [] };
    }),
  ];
  const missing = [...names].flatMap(([key, ref]): Asset[] =>
    here.has(key)
      ? []
      : [
          {
            kind: ref.kind,
            id: ref.id,
            name: ref.name || 'Unknown file',
            place: 'missing',
            about: 'Not here',
            facts: [],
            usedIn: users.get(key) ?? [],
          },
        ],
  );
  const kinds = Object.keys(KIND_NAMES);
  return [...here.values(), ...stored, ...missing].sort(
    (a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
      (a.id < b.id ? -1 : 1),
  );
}

export interface AssetFilter {
  /** Words to look for, in any order (see `search`). */
  text: string;
  kind: AssetKind | null;
  place: Place | null;
}

/** The assets that `filter` lets through; with words to look for, the best come first. */
export function findAssets(assets: readonly Asset[], filter: AssetFilter): Asset[] {
  const entries = assets
    .filter((a) => filter.kind === null || a.kind === filter.kind)
    .filter((a) => filter.place === null || a.place === filter.place)
    .map((asset) => ({
      asset,
      name: asset.name,
      category: `${KIND_NAMES[asset.kind]} ${asset.about}`,
    }));
  return search(entries, filter.text).map((e) => e.asset);
}

/** The setting of a node that plays a sound of the library: a file, or something built in. */
export function settingOf(asset: Pick<Asset, 'id' | 'place'>): string {
  return asset.place === 'built-in' ? asset.id : soundKey(asset);
}

/** "0.35 s", "12 s", "3:05". */
export function duration(seconds: number): string {
  if (seconds < 10) return `${seconds < 1 ? seconds.toFixed(2) : seconds.toFixed(1)} s`;
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "120 KB", "3.4 MB". */
export function fileSize(bytes: number): string {
  const kb = bytes / 1024;
  return kb < 1000 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
}
