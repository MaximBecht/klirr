// Presets: named sounds the user saves and loads again. A preset holds the amp parameters
// (channel, cabinet, every knob), not the audio setup and not bypass. A rig preset, saved on
// the rig canvas, holds a whole rig instead; a saved lane holds a part of one.
//
// The browser keeps them in localStorage, the desktop app in its settings file (under
// `presets`, `rigPresets` and `rigLanes`, fields its native side keeps as they are). Both
// store the same lists. Rigs have a list of their own because the amp cannot show them: saving presets there
// must not touch them, nor must an older Klirr, which knows only the first list.

import { P, spec } from './params';
import { paramsFromRecord, paramsToRecord } from './settings';

export interface Preset {
  name: string;
  params: number[];
}

export interface RigPreset {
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

const KEY = 'klirr.presets.v1';
const RIG_KEY = 'klirr.rig-presets.v1';
const LANE_KEY = 'klirr.rig-lanes.v1';

/** A name as stored: spaces trimmed and collapsed, at most `MAX_NAME` characters. */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** Names match without regard to case, so "Lead" and "lead" are one preset. */
function sameName(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

function sorted<T extends { name: string }>(list: T[]): T[] {
  return list.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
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

/** `list` with `params` saved under `name` (see `put`). Bypass is never saved. */
export function savePreset(
  list: readonly Preset[],
  name: string,
  params: readonly number[],
): Preset[] {
  const kept = [...params];
  kept[P.Bypass] = 0;
  return put(list, { name, params: kept });
}

/** `list` with `rig` saved under `name` (see `put`). */
export function saveRigPreset(list: readonly RigPreset[], name: string, rig: object): RigPreset[] {
  return put(list, { name, rig });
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
): { name: string; params: Record<string, number> }[] {
  const bypass = spec(P.Bypass).name;
  return list.map((p) => ({
    name: p.name,
    params: Object.fromEntries(
      Object.entries(paramsToRecord(p.params)).filter(([name]) => name !== bypass),
    ),
  }));
}

/** Stored presets; broken entries are dropped, missing parameters take their default. */
export function presetsFromRaw(raw: unknown): Preset[] {
  return readList(raw, (e) => ({ params: paramsFromRecord(e.params) }));
}

/** Stored rig presets (stored as they are); entries without a rig are dropped. */
export function rigPresetsFromRaw(raw: unknown): RigPreset[] {
  return readList(raw, ({ rig }) => (isRecord(rig) ? { rig } : null));
}

/** Stored lanes (stored as they are); entries without a lane are dropped. */
export function lanesFromRaw(raw: unknown): SavedLane[] {
  return readList(raw, ({ lane }) => (isRecord(lane) ? { lane } : null));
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
