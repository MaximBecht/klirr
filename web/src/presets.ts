// Presets: named sounds the user saves and loads again. A preset holds the amp parameters
// (channel, cabinet, every knob), not the audio setup and not bypass.
//
// The browser keeps them in localStorage, the desktop app in its settings file (under
// `presets`, a field its native side keeps as it is). Both store the same list.

import { P, spec } from './params';
import { paramsFromRecord, paramsToRecord } from './settings';

export interface Preset {
  name: string;
  params: number[];
}

/** Longest preset name, in characters. */
export const MAX_NAME = 40;

const KEY = 'klirr.presets.v1';

/** A name as stored: spaces trimmed and collapsed, at most `MAX_NAME` characters. */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** Names match without regard to case, so "Lead" and "lead" are one preset. */
function sameName(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

function sorted(list: Preset[]): Preset[] {
  return list.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
}

/** The preset of that name, if there is one. */
export function findPreset(list: readonly Preset[], name: string): Preset | undefined {
  const clean = cleanName(name);
  return list.find((p) => sameName(p.name, clean));
}

/**
 * `list` with `params` saved under `name`: a preset of the same name is replaced (and
 * takes the new spelling), otherwise one is added. Bypass is never saved.
 */
export function savePreset(
  list: readonly Preset[],
  name: string,
  params: readonly number[],
): Preset[] {
  const clean = cleanName(name);
  if (!clean) return [...list];
  const kept = [...params];
  kept[P.Bypass] = 0;
  return sorted([...list.filter((p) => !sameName(p.name, clean)), { name: clean, params: kept }]);
}

/** `list` without the preset of that name. */
export function deletePreset(list: readonly Preset[], name: string): Preset[] {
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
  if (!Array.isArray(raw)) return [];
  const out: Preset[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? cleanName(e.name) : '';
    // The first of two that share a name wins.
    if (!name || out.some((p) => sameName(p.name, name))) continue;
    out.push({ name, params: paramsFromRecord(e.params) });
  }
  return sorted(out);
}

export function loadPresets(storage: Pick<Storage, 'getItem'> | undefined): Preset[] {
  try {
    return presetsFromRaw(JSON.parse(storage?.getItem(KEY) ?? 'null'));
  } catch {
    return [];
  }
}

/** Saves the presets; false if storage refused them. */
export function storePresets(
  storage: Pick<Storage, 'setItem'> | undefined,
  list: readonly Preset[],
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(KEY, JSON.stringify(presetsToRaw(list)));
    return true;
  } catch {
    return false;
  }
}
