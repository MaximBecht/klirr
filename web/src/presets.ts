// Presets: named sounds the user saves and loads again. A preset holds the amp parameters
// (channel, cabinet, every knob), not the audio setup and not bypass. A rig preset, saved on
// the rig canvas, holds a whole rig instead; a saved lane holds a part of one.
//
// The browser keeps them in localStorage, the desktop app in its settings file (under
// `presets`, `rigPresets` and `rigLanes`, fields its native side keeps as they are). Both
// store the same lists. Rigs have a list of their own because the amp cannot show them: saving presets there
// must not touch them, nor must an older Klirr, which knows only the first list.
//
// What the user says about a preset (tags, whether it is a favourite) is kept with it. What comes
// with Klirr is not in these lists, so its favourites have a small list of their own.

import { P, spec } from './params';
import { paramsFromRecord, paramsToRecord } from './settings';

/** What is kept with a preset besides its sound. */
export interface PresetNotes {
  /** The user's tags for it, as `cleanTags` leaves them; absent if there are none. */
  tags?: readonly string[];
  /** Absent if it is none. */
  favourite?: true;
  /** When it was saved last, in ms since 1970; absent if that was before this was noted. */
  saved?: number;
}

export interface Preset extends PresetNotes {
  name: string;
  params: number[];
}

export interface RigPreset extends PresetNotes {
  name: string;
  /** The rig as stored (a `GraphDocument`); unread until it is opened. */
  rig: object;
}

/** A lane of a rig, saved to be added to any rig. */
export interface SavedLane {
  name: string;
  /** The lane as stored (a rig snippet); unread until it is added. */
  lane: object;
}

/** Longest preset name, in characters. */
export const MAX_NAME = 40;

/** Longest tag, in characters. */
export const MAX_TAG = 24;

const KEY = 'klirr.presets.v1';
const RIG_KEY = 'klirr.rig-presets.v1';
const LANE_KEY = 'klirr.rig-lanes.v1';
const FAVOURITES_KEY = 'klirr.favourite-presets';

// Made once: a list of hundreds is compared a lot.
const SAME = new Intl.Collator(undefined, { sensitivity: 'accent' });
const ORDER = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** A name as stored: spaces trimmed and collapsed, at most `MAX_NAME` characters. */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** Tags as stored: like names, but shorter, each once whatever its case, and sorted. */
export function cleanTags(raw: readonly string[]): string[] {
  const tags: string[] = [];
  for (const r of raw) {
    const tag = r.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG).trim();
    if (tag && !tags.some((t) => sameName(t, tag))) tags.push(tag);
  }
  return tags.sort(byName);
}

/** Names match without regard to case, so "Lead" and "lead" are one preset. So do tags. */
export function sameName(a: string, b: string): boolean {
  return SAME.compare(a, b) === 0;
}

/** The order of names and tags: "Crunch 2" is before "Crunch 10". */
export function byName(a: string, b: string): number {
  return ORDER.compare(a, b);
}

function sorted<T extends { name: string }>(list: T[]): T[] {
  return list.sort((a, b) => byName(a.name, b.name));
}

/** The preset of that name, if there is one. */
export function findPreset<T extends { name: string }>(
  list: readonly T[],
  name: string,
): T | undefined {
  const clean = cleanName(name);
  return list.find((p) => sameName(p.name, clean));
}

/**
 * `list` with `preset` in it: one of the same name is replaced (and takes the new spelling),
 * otherwise it is added. Without a name it is not.
 */
function put<T extends { name: string }>(list: readonly T[], preset: T): T[] {
  const name = cleanName(preset.name);
  if (!name) return [...list];
  return sorted([...list.filter((p) => !sameName(p.name, name)), { ...preset, name }]);
}

/** What is noted when a preset is saved; what is left out stays as it was. */
export interface SaveNotes {
  tags?: readonly string[] | undefined;
  saved?: number | undefined;
}

/** The notes for a preset that is saved, perhaps in place of one of that name. */
function notesFor(list: readonly (PresetNotes & { name: string })[], name: string, on: SaveNotes) {
  const old = findPreset(list, name);
  return notes({
    tags: on.tags ?? old?.tags,
    favourite: old?.favourite,
    saved: on.saved ?? old?.saved,
  });
}

/** `list` with `params` saved under `name` (see `put`). Bypass is never saved. */
export function savePreset(
  list: readonly Preset[],
  name: string,
  params: readonly number[],
  on: SaveNotes = {},
): Preset[] {
  const kept = [...params];
  kept[P.Bypass] = 0;
  return put(list, { ...notesFor(list, name, on), name, params: kept });
}

/** `list` with `rig` saved under `name` (see `put`). */
export function saveRigPreset(
  list: readonly RigPreset[],
  name: string,
  rig: object,
  on: SaveNotes = {},
): RigPreset[] {
  return put(list, { ...notesFor(list, name, on), name, rig });
}

/** What can be changed about a saved preset without opening it. */
export interface PresetChange {
  name?: string;
  tags?: readonly string[];
  favourite?: boolean;
}

/**
 * `list` with the preset of that name changed. Null if there is none, or if it would get no name,
 * or that of another: that one must not be lost.
 */
export function changePreset<T extends PresetNotes & { name: string }>(
  list: readonly T[],
  name: string,
  change: PresetChange,
): T[] | null {
  const old = findPreset(list, name);
  const next = cleanName(change.name ?? name);
  const taken = findPreset(list, next);
  if (!old || !next || (taken && taken !== old)) return null;
  const { tags, favourite, saved, ...content } = old;
  const changed = {
    ...content,
    ...notes({
      tags: change.tags ?? tags,
      favourite: change.favourite ?? favourite,
      saved,
    }),
    name: change.name === undefined ? old.name : next,
  } as T;
  return sorted(list.map((p) => (p === old ? changed : p)));
}

/** `list` with `lane` saved under `name` (see `put`). */
export function saveLane(list: readonly SavedLane[], name: string, lane: object): SavedLane[] {
  return put(list, { name, lane });
}

/** `list` without the preset of that name. */
export function deletePreset<T extends { name: string }>(list: readonly T[], name: string): T[] {
  const clean = cleanName(name);
  return list.filter((p) => !sameName(p.name, clean));
}

/** Presets as stored: parameters by name, like the settings. */
export function presetsToRaw(
  list: readonly Preset[],
): (PresetNotes & { name: string; params: Record<string, number> })[] {
  const bypass = spec(P.Bypass).name;
  return list.map((p) => ({
    ...p,
    params: Object.fromEntries(
      Object.entries(paramsToRecord(p.params)).filter(([name]) => name !== bypass),
    ),
  }));
}

/** Stored presets; broken entries are dropped, missing parameters take their default. */
export function presetsFromRaw(raw: unknown): Preset[] {
  return readList(raw, (e) => ({ ...notes(e), params: paramsFromRecord(e.params) }));
}

/** Stored rig presets (stored as they are); entries without a rig are dropped. */
export function rigPresetsFromRaw(raw: unknown): RigPreset[] {
  return readList(raw, ({ rig, ...e }) => (isRecord(rig) ? { ...notes(e), rig } : null));
}

/** Stored lanes (stored as they are); entries without a lane are dropped. */
export function lanesFromRaw(raw: unknown): SavedLane[] {
  return readList(raw, ({ lane }) => (isRecord(lane) ? { lane } : null));
}

/** The notes in a stored preset, or for one: what is broken or empty is left out. */
function notes(raw: { tags?: unknown; favourite?: unknown; saved?: unknown }): PresetNotes {
  const { tags, favourite, saved } = raw;
  const clean = Array.isArray(tags)
    ? cleanTags((tags as unknown[]).filter((t) => typeof t === 'string'))
    : [];
  return {
    ...(clean.length > 0 && { tags: clean }),
    ...(favourite === true && { favourite }),
    ...(typeof saved === 'number' && Number.isFinite(saved) && { saved }),
  };
}

/** The favourites among what comes with Klirr, by key: as stored, without what is broken. */
export function favouritesFromRaw(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set((raw as unknown[]).filter((k) => typeof k === 'string'))];
}

function isRecord(v: unknown): v is object {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A stored list, with what `read` makes of each entry that has a name; null drops it. */
function readList<T extends object>(
  raw: unknown,
  read: (entry: Record<string, unknown>) => T | null,
): (T & { name: string })[] {
  if (!Array.isArray(raw)) return [];
  const out: (T & { name: string })[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? cleanName(e.name) : '';
    // The first of two that share a name wins.
    if (!name || out.some((p) => sameName(p.name, name))) continue;
    const content = read(e);
    if (content) out.push({ ...content, name });
  }
  return sorted(out);
}

export function loadPresets(storage: Pick<Storage, 'getItem'> | undefined): Preset[] {
  return presetsFromRaw(readKey(storage, KEY));
}

export function loadRigPresets(storage: Pick<Storage, 'getItem'> | undefined): RigPreset[] {
  return rigPresetsFromRaw(readKey(storage, RIG_KEY));
}

export function loadFavourites(storage: Pick<Storage, 'getItem'> | undefined): string[] {
  return favouritesFromRaw(readKey(storage, FAVOURITES_KEY));
}

export function loadLanes(storage: Pick<Storage, 'getItem'> | undefined): SavedLane[] {
  return lanesFromRaw(readKey(storage, LANE_KEY));
}

function readKey(storage: Pick<Storage, 'getItem'> | undefined, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Saves the presets; false if storage refused them. */
export function storePresets(
  storage: Pick<Storage, 'setItem'> | undefined,
  list: readonly Preset[],
): boolean {
  return writeKey(storage, KEY, presetsToRaw(list));
}

/** Saves the rig presets; false if storage refused them. */
export function storeRigPresets(
  storage: Pick<Storage, 'setItem'> | undefined,
  list: readonly RigPreset[],
): boolean {
  return writeKey(storage, RIG_KEY, list);
}

/** Saves the favourites among what comes with Klirr; false if storage refused them. */
export function storeFavourites(
  storage: Pick<Storage, 'setItem'> | undefined,
  keys: readonly string[],
): boolean {
  return writeKey(storage, FAVOURITES_KEY, keys);
}

/** Saves the lanes; false if storage refused them. */
export function storeLanes(
  storage: Pick<Storage, 'setItem'> | undefined,
  list: readonly SavedLane[],
): boolean {
  return writeKey(storage, LANE_KEY, list);
}

function writeKey(
  storage: Pick<Storage, 'setItem'> | undefined,
  key: string,
  value: unknown,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
