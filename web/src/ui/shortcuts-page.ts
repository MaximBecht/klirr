// The page of the settings with the keyboard shortcuts: every command that is there, with its keys.
// A click on one waits for the new keys. If another command has them, the row asks which of the two
// is to have them.

import './shortcuts-page.css';

import { COMMAND_GROUPS, COMMAND_IDS, COMMANDS, FIXED, fixedFor, type CommandId } from './commands';
import { setIcon, setLabel } from './icons';
import { comboOf, keptBy, partsOf, type Combo } from './keys';
import { el } from './knob';
import type { Conflict, Shortcuts } from './shortcuts';

export interface ShortcutsPageOptions {
  say: (message: string) => void;
  /** Whether a browser is around the app, which keeps some keys for itself. */
  inBrowser: boolean;
  /** Whether the commands of the rig are there. */
  hasRig: boolean;
}

/** The parts of a command's row. */
interface Row {
  element: HTMLElement;
  /** Its keys, as buttons in their order. */
  keys: HTMLButtonElement[];
  add: HTMLButtonElement;
  note: HTMLElement;
}

/** What waits for new keys. */
interface Waiting {
  id: CommandId;
  /** Which of the command's keys they replace; null for one more. */
  at: number | null;
  button: HTMLButtonElement;
  /** Makes the button what it was. */
  restore: () => void;
}

const listOf = new Intl.ListFormat('en-GB', { type: 'conjunction' });

export class ShortcutsPage {
  private readonly rows = new Map<CommandId, Row>();
  private waiting: Waiting | null = null;

  constructor(
    private readonly list: HTMLElement,
    private readonly shortcuts: Shortcuts,
    private readonly options: ShortcutsPageOptions,
  ) {
    list.addEventListener('keydown', (e) => {
      // A key that is still held down would press the button that comes next.
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
    });
    shortcuts.onChange(() => {
      this.render();
    });
    this.render();
  }

  /** What can be said about all of them. */
  hint(): string {
    const how = 'Click a key or ADD, then press the new ones. Esc cancels.';
    if (!this.options.inBrowser) return how;
    const kept = ['T', 'W', 'N'].map((key) => this.shortcuts.show(`Mod+${key}`).text);
    return `${how} The browser keeps some for itself, such as ${listOf.format(kept)}.`;
  }

  private render(): void {
    const { shortcuts, options, rows, list } = this;
    this.waiting = null;
    rows.clear();
    list.replaceChildren();
    const card = (title: string, content: HTMLElement[]) => {
      if (content.length === 0) return;
      const heading = el('h4', 'setting-heading');
      heading.textContent = title;
      const e = el('div', 'setting-card');
      e.append(...content);
      list.append(heading, e);
    };
    for (const group of COMMAND_GROUPS) {
      const ids = COMMAND_IDS.filter((id) => COMMANDS[id].group === group && shortcuts.has(id));
      card(
        group,
        ids.map((id) => this.row(id)),
      );
    }
    card(
      'Always the same',
      FIXED.filter((f) => options.hasRig || !f.rig).map(({ name, why, keys }) => {
        const value = el('span', 'setting-value');
        value.textContent = keys.map((combo) => shortcuts.show(combo).text).join(' · ');
        const { row, title } = settingRow(name, value);
        const hint = el('p', 'setting-hint');
        hint.textContent = why;
        title.append(hint);
        return row;
      }),
    );
  }

  private row(id: CommandId): HTMLElement {
    const { shortcuts } = this;
    const name = shortcuts.nameOf(id);
    const combos = shortcuts.keysOf(id);
    const keys: HTMLButtonElement[] = [];
    const parts = combos.map((combo, at) => {
      const { text } = shortcuts.show(combo);
      const change = button('btn btn--ghost shortcut-key', () => {
        this.wait(id, at, change);
      });
      change.textContent = text;
      change.title = 'Change';
      change.setAttribute('aria-label', `${text}, change`);
      keys.push(change);
      const remove = button('shortcut-remove', () => {
        this.set(
          id,
          combos.filter((k) => k !== combo),
        );
      });
      setIcon(remove, 'close', `Remove ${text}`);
      remove.title = 'Remove';
      const pair = el('span', 'shortcut-pair');
      pair.append(change, remove);
      return pair;
    });
    const add = button('btn btn--ghost shortcut-add', () => {
      this.wait(id, null, add);
    });
    if (combos.length === 0) setLabel(add, 'add', 'ADD');
    else setIcon(add, 'add', 'Add keys');
    add.setAttribute('aria-label', 'Add keys');
    add.title = 'Add keys';
    const reset = button('btn btn--ghost', () => {
      this.ask(id, shortcuts.defaultsOf(id));
    });
    setLabel(reset, 'reset', 'RESET');
    const { text: first } = this.describe(shortcuts.defaultsOf(id));
    reset.title = `Back to ${first}`;
    reset.hidden = !shortcuts.isChanged(id);

    const { row, control } = settingRow(name, ...parts, add, reset);
    row.classList.add('shortcut');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', name);
    row.dataset.command = id;
    // The search finds a command by its keys, too.
    const { keywords = '' } = COMMANDS[id];
    row.dataset.keywords = `${keywords} ${combos.map((k) => shortcuts.show(k).text).join(' ')}`;
    control.classList.add('shortcut-keys');
    const note = el('div', 'shortcut-note');
    note.setAttribute('role', 'alert');
    row.append(note);
    this.rows.set(id, { element: row, keys, add, note });
    return row;
  }

  private describe(combos: readonly Combo[]): { text: string } {
    const all = combos.map((combo) => this.shortcuts.show(combo).text);
    return { text: all.length === 0 ? 'no keys' : listOf.format(all) };
  }

  // ── Waiting for keys ─────────────────────────────────────

  private wait(id: CommandId, at: number | null, on: HTMLButtonElement): void {
    this.cancel();
    this.clearNotes();
    const before = [...on.childNodes];
    const label = on.getAttribute('aria-label') ?? '';
    // It gets no narrower: what is beside it must not move away from under the pointer.
    on.style.minWidth = `${on.offsetWidth}px`;
    on.classList.add('is-waiting');
    on.textContent = 'Press keys…';
    on.setAttribute('aria-label', 'Press the new keys, or Escape to cancel');
    const listening = new AbortController();
    const { signal } = listening;
    this.waiting = {
      id,
      at,
      button: on,
      restore: () => {
        listening.abort();
        on.style.minWidth = '';
        on.classList.remove('is-waiting');
        on.replaceChildren(...before);
        on.setAttribute('aria-label', label);
      },
    };
    // Not every browser does that with a click.
    on.focus();
    on.addEventListener(
      'keydown',
      (e) => {
        this.hear(e);
      },
      { signal },
    );
    on.addEventListener(
      'blur',
      () => {
        this.cancel();
        this.clearNotes();
      },
      { signal },
    );
  }

  private cancel(): void {
    const { waiting } = this;
    this.waiting = null;
    waiting?.restore();
  }

  private hear(e: KeyboardEvent): void {
    const { waiting, shortcuts } = this;
    if (!waiting) return;
    // Nothing else is to happen with these keys.
    e.stopPropagation();
    const combo = comboOf(e);
    // The keyboard goes on to the next control, as always.
    if (combo !== null && partsOf(combo).key === 'Tab' && !e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === 'Escape') {
      this.cancel();
      this.clearNotes();
      return;
    }
    if (combo === null) return;
    const refusal = this.refusal(combo);
    if (refusal !== null) {
      this.note(waiting.id, refusal);
      return;
    }
    const { id, at } = waiting;
    const keys = [...shortcuts.keysOf(id)];
    if (at === null) keys.push(combo);
    else keys[at] = combo;
    this.cancel();
    this.ask(id, [...new Set(keys)], combo);
  }

  /** Why a combination cannot be used; null if it can. */
  private refusal(combo: Combo): string | null {
    const { shortcuts, options } = this;
    const { text } = shortcuts.show(combo);
    const fixed = fixedFor(combo, options.hasRig);
    if (fixed) return `${text} always means: ${fixed.name.toLowerCase()}. Press other keys.`;
    const keeper = keptBy(combo, options.inBrowser);
    if (keeper === null) return null;
    return `${sentence(keeper)} keeps ${text} for itself. Press other keys.`;
  }

  // ── Changing them ────────────────────────────────────────

  /** Gives a command these keys, once the user agrees to what others lose. */
  private ask(id: CommandId, keys: readonly Combo[], added?: Combo): void {
    const { shortcuts } = this;
    this.clearNotes();
    const conflicts = shortcuts.conflicts(id, keys);
    if (conflicts.length === 0) {
      this.set(id, keys, added);
      return;
    }
    const replace = button('btn btn--start btn--compact', () => {
      this.set(id, keys, added, conflicts);
    });
    replace.textContent = 'REPLACE';
    const cancel = button('btn btn--ghost', () => {
      this.clearNotes();
      this.rows.get(id)?.add.focus({ preventScroll: true });
    });
    cancel.textContent = 'CANCEL';
    const uses = conflicts.map(({ combo, owner }) => {
      const where = shortcuts.has(owner) ? '' : ', which is not on this page';
      return `${shortcuts.show(combo).text} is used by “${shortcuts.nameOf(owner)}”${where}`;
    });
    this.note(id, `${listOf.format(uses)}.`, replace, cancel);
    replace.focus({ preventScroll: true });
  }

  private set(
    id: CommandId,
    keys: readonly Combo[],
    added?: Combo,
    conflicts: readonly Conflict[] = [],
  ): void {
    const { shortcuts, options } = this;
    shortcuts.set(id, keys);
    const { text } = this.describe(shortcuts.keysOf(id));
    const lost = conflicts.map(({ combo, owner }) => {
      return ` ${shortcuts.show(combo).text} is no longer for ${shortcuts.nameOf(owner)}.`;
    });
    options.say(`${shortcuts.nameOf(id)}: ${text}.${lost.join('')}`);
    // Everything was drawn anew.
    const row = this.rows.get(id);
    const at = added === undefined ? -1 : shortcuts.keysOf(id).indexOf(added);
    (row?.keys[at] ?? row?.add)?.focus({ preventScroll: true });
  }

  // ── What a row has to say ────────────────────────────────

  private note(id: CommandId, text: string, ...buttons: HTMLButtonElement[]): void {
    const note = this.rows.get(id)?.note;
    if (!note) return;
    const line = el('span');
    line.textContent = text;
    note.replaceChildren(line, ...buttons);
    note.onkeydown = (e) => {
      if (e.key !== 'Escape') return;
      // Not the window.
      e.preventDefault();
      buttons.at(-1)?.click();
    };
    note.scrollIntoView({ block: 'nearest' });
  }

  private clearNotes(): void {
    for (const { note } of this.rows.values()) note.replaceChildren();
  }
}

/** A row of a card: a name, and what is at its end. */
function settingRow(name: string, ...content: HTMLElement[]) {
  const row = el('div', 'setting');
  const title = el('div', 'setting-name');
  title.textContent = name;
  const control = el('div', 'setting-control');
  control.append(...content);
  row.append(title, control);
  return { row, title, control };
}

function button(className: string, run: () => void): HTMLButtonElement {
  const b = el('button', className);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
