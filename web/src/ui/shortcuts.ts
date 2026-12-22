// The keyboard shortcuts as the user set them: which command (`commands.ts`) a combination of keys
// (`keys.ts`) is for. It hears the keys of every window, and tells the menus and tooltips what to
// write. Never are two commands on one combination.
//
// Only what differs from the defaults is stored, by command: `{ "undo": ["Mod+U"] }`, or an empty
// list for one without keys.

import { COMMAND_IDS, COMMANDS, fixedFor, type CommandId } from './commands';
import { hasOwnKeys, isElement, isField } from './dom';
import {
  comboOf,
  isMac,
  isPlain,
  isTyping,
  parseCombo,
  partsOf,
  showCombo,
  type Combo,
  type Shortcut,
} from './keys';

/** What a command does on this page. */
export interface CommandAction {
  /** Gets what had the keyboard. */
  run: (target: EventTarget | null) => void;
  /** What it is called here, if not as in the list. */
  name?: string;
  /** The window (its id) that it opens, and closes again: the keys count while that is open. */
  opens?: string;
  /** Whether the keys count whatever is open. */
  always?: boolean;
}

/** A combination that someone wants, and the command that has it. */
export interface Conflict {
  combo: Combo;
  owner: CommandId;
}

export interface ShortcutsOptions {
  /** What was kept, unchecked. */
  stored: unknown;
  /** Keeps what differs from the defaults. */
  keep: (stored: Record<string, unknown>) => void;
  mac?: boolean;
}

type Bindings = Record<CommandId, readonly Combo[]>;

export class Shortcuts {
  private readonly mac: boolean;
  private readonly keep: ShortcutsOptions['keep'];
  private bindings: Bindings;
  /** What is stored for commands of a newer Klirr. */
  private others: Record<string, unknown> = {};
  private readonly actions = new Map<CommandId, CommandAction>();
  private readonly listeners: (() => void)[] = [];

  constructor({ stored, keep, mac = isMac() }: ShortcutsOptions) {
    this.mac = mac;
    this.keep = keep;
    this.bindings = this.read(stored);
  }

  // ── The commands ─────────────────────────────────────────

  /** Says what commands do on this page. */
  provide(actions: Partial<Record<CommandId, CommandAction | CommandAction['run']>>): void {
    for (const id of COMMAND_IDS) {
      const action = actions[id];
      if (action) this.actions.set(id, typeof action === 'function' ? { run: action } : action);
    }
  }

  /** Whether a command is there on this page. */
  has(id: CommandId): boolean {
    return this.actions.has(id);
  }

  nameOf(id: CommandId): string {
    return this.actions.get(id)?.name ?? COMMANDS[id].name;
  }

  // ── Their keys ───────────────────────────────────────────

  keysOf(id: CommandId): readonly Combo[] {
    return this.bindings[id];
  }

  /** The command on a combination, also one that is not there on this page. */
  ownerOf(combo: Combo): CommandId | undefined {
    return COMMAND_IDS.find((id) => this.bindings[id].includes(combo));
  }

  /** Whether a command has other keys than at first; without one, whether any has. */
  isChanged(id?: CommandId): boolean {
    if (id === undefined) return COMMAND_IDS.some((i) => this.isChanged(i));
    return !isSame(this.bindings[id], this.defaultsOf(id));
  }

  defaultsOf(id: CommandId): readonly Combo[] {
    const { keys, macKeys } = COMMANDS[id];
    return (this.mac ? macKeys : undefined) ?? keys;
  }

  /** What stands in the way of giving a command these keys. */
  conflicts(id: CommandId, keys: readonly Combo[]): Conflict[] {
    return keys.flatMap((combo) => {
      const owner = this.ownerOf(combo);
      return owner === undefined || owner === id ? [] : [{ combo, owner }];
    });
  }

  /** Gives a command these keys, and takes them from any other. */
  set(id: CommandId, keys: readonly Combo[]): void {
    const next = { ...this.bindings };
    for (const { combo, owner } of this.conflicts(id, keys)) {
      next[owner] = next[owner].filter((k) => k !== combo);
    }
    const defaults = this.defaultsOf(id);
    const wanted = [...new Set(keys)];
    // In their first order, too, if they are the first ones again.
    next[id] = isSame(wanted, defaults) ? defaults : wanted;
    this.change(next);
  }

  /** Gives all of them the keys they had at first. */
  resetAll(): void {
    this.change(this.read(this.others));
  }

  /** Takes over what was stored elsewhere, as by another tab. */
  load(stored: unknown): void {
    this.bindings = this.read(stored);
    this.tell();
  }

  private change(next: Bindings): void {
    this.bindings = next;
    const changed = COMMAND_IDS.filter((id) => this.isChanged(id));
    this.keep({ ...this.others, ...Object.fromEntries(changed.map((id) => [id, next[id]])) });
    this.tell();
  }

  private read(stored: unknown): Bindings {
    const isObject = typeof stored === 'object' && stored !== null && !Array.isArray(stored);
    const entries = new Map<string, unknown>(isObject ? Object.entries(stored) : []);
    this.others = Object.fromEntries([...entries].filter(([id]) => !Object.hasOwn(COMMANDS, id)));
    const taken = new Set<Combo>();
    const free = (keys: readonly Combo[]) =>
      keys.filter((combo) => {
        const isFree = !taken.has(combo);
        taken.add(combo);
        return isFree;
      });
    // What the user chose comes first: a default that is taken by then is left out.
    const chosen = new Map<CommandId, readonly Combo[]>();
    for (const id of COMMAND_IDS) {
      const keys = readKeys(entries.get(id));
      if (keys) chosen.set(id, free(keys));
    }
    return Object.fromEntries(
      COMMAND_IDS.map((id) => [id, chosen.get(id) ?? free(this.defaultsOf(id))]),
    ) as Bindings;
  }

  // ── Showing them ─────────────────────────────────────────

  /** Calls `listener` whenever keys have changed. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }

  /** How a combination is written on this computer. */
  show(combo: Combo): Shortcut {
    return showCombo(combo, this.mac);
  }

  /** The keys of a command, for its label; undefined if it has none. */
  labelOf(id: CommandId): Shortcut | undefined {
    const [combo] = this.bindings[id];
    return combo === undefined ? undefined : this.show(combo);
  }

  /** A text with the keys of a command behind it, if it has any. */
  withKeys(text: string, id: CommandId): string {
    const label = this.labelOf(id);
    return label ? `${text} (${label.text})` : text;
  }

  /** Gives a button its tooltip, with the keys that do the same, now and after a change. */
  mark(button: HTMLElement, id: CommandId, title = button.title): void {
    // Its text alone would say nothing new.
    const isText = title.toLowerCase() === button.textContent.trim().toLowerCase();
    const update = () => {
      const { aria } = this.labelOf(id) ?? {};
      button.title = isText && aria === undefined ? '' : this.withKeys(title, id);
      if (aria === undefined) button.removeAttribute('aria-keyshortcuts');
      else button.setAttribute('aria-keyshortcuts', aria);
    };
    update();
    this.onChange(update);
  }

  // ── Hearing them ─────────────────────────────────────────

  /** Hears the keys of a window: this one, or that of a panel. */
  listenTo(view: Window): void {
    const { document } = view;
    document.addEventListener('keydown', (e) => {
      this.onKey(e, document);
    });
  }

  private onKey(e: KeyboardEvent, document: Document): void {
    if (e.defaultPrevented) return;
    const combo = comboOf(e);
    const id = combo === null ? undefined : this.ownerOf(combo);
    const action = id && this.actions.get(id);
    if (combo === null || !id || !action) return;
    const { scope, repeats } = COMMANDS[id];
    const { target } = e;
    if (isField(target) && (scope !== 'everywhere' || isTyping(combo))) return;
    if (scope === 'canvas' && hasOwnKeys(target)) return;
    if (isPlain(combo) && usesKey(target, partsOf(combo).key)) return;
    // What is open comes first, but the browser is not to take the keys for something else.
    const isCovered =
      !action.always &&
      [...document.querySelectorAll(':popover-open')].some((p) => p.id !== action.opens);
    if (isCovered && (scope !== 'everywhere' || isPlain(combo))) return;
    e.preventDefault();
    if (isCovered || (e.repeat && !repeats)) return;
    action.run(target);
  }
}

/** The stored keys of a command; null if there are none, or nothing usable is in them. */
function readKeys(stored: unknown): Combo[] | null {
  if (!Array.isArray(stored)) return null;
  const keys = stored
    .map(parseCombo)
    .filter((combo) => combo !== null)
    .filter((combo) => !fixedFor(combo));
  return keys.length > 0 || stored.length === 0 ? keys : null;
}

function isSame(a: readonly Combo[], b: readonly Combo[]): boolean {
  return a.length === b.length && a.every((combo) => b.includes(combo));
}

/** Whether a control that has the keyboard does something with a key itself. */
function usesKey(target: EventTarget | null, key: string): boolean {
  if (!isElement(target)) return false;
  // These go to an entry by its letters.
  if (target.closest('[contenteditable], [role="listbox"], [role="menu"], [role="tree"]')) {
    return true;
  }
  if (key === 'Enter' || key === 'Space') {
    return target.closest('button, a[href], summary, [role="button"], [role="radio"]') !== null;
  }
  if (/^(Home|End|Page(Up|Down)|Delete|Backspace)$/.test(key)) {
    return target.closest('[role="slider"]') !== null;
  }
  return false;
}

// ── Keeping them ───────────────────────────────────────────

/** Where the browser keeps them. */
export const SHORTCUTS_KEY = 'klirr.shortcuts';

/** What the window's storage has, unchecked; undefined if nothing is there. */
export function loadShortcuts(storage: Pick<Storage, 'getItem'> | undefined): unknown {
  try {
    return JSON.parse(storage?.getItem(SHORTCUTS_KEY) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

/** Whether the window's storage took them. */
export function storeShortcuts(
  storage: Pick<Storage, 'setItem'> | undefined,
  stored: Record<string, unknown>,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SHORTCUTS_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}
