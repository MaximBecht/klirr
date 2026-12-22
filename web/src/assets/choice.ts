// Which entries of a list are chosen: one, or several with Ctrl and Shift, as in a file manager.

export interface Choice {
  /** The one that keys go on from, and that is dragged and used. */
  readonly active: string | null;
  /** Where a range starts. */
  readonly anchor: string | null;
  readonly chosen: ReadonlySet<string>;
}

/** Only this one; this one too, or no longer; or all from the anchor to this one. */
export type How = 'one' | 'toggle' | 'range';

export const NOTHING: Choice = { active: null, anchor: null, chosen: new Set() };

export const only = (key: string): Choice => ({ active: key, anchor: key, chosen: new Set([key]) });

/** Chooses entry number `at` of `keys`, or the nearest there is. */
export function choose(keys: readonly string[], now: Choice, at: number, how: How): Choice {
  const to = Math.max(0, Math.min(keys.length - 1, at));
  const key = keys[to];
  if (key === undefined) return now;
  if (how === 'toggle') {
    const chosen = new Set(now.chosen);
    if (!chosen.delete(key)) chosen.add(key);
    return { active: key, anchor: key, chosen };
  }
  const from = how === 'range' && now.anchor !== null ? keys.indexOf(now.anchor) : -1;
  if (from < 0) return only(key);
  const chosen = new Set(keys.slice(Math.min(from, to), Math.max(from, to) + 1));
  return { active: key, anchor: now.anchor, chosen };
}

/** Chooses all of them; the active one stays, if it is there. */
export function chooseAll(keys: readonly string[], now: Choice): Choice {
  const active = now.active !== null && keys.includes(now.active) ? now.active : (keys[0] ?? null);
  return { active, anchor: active, chosen: new Set(keys) };
}
