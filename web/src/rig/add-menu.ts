// The Add menu: a search field, and below it a list with one entry always highlighted. The
// keyboard stays in the field; arrow keys and the mouse wheel move the highlight, and the list
// follows. Where there is more above or below, an arrow says so. A line at the bottom says what
// the highlighted entry does.

import type { Point } from '../graph';
import { kindIcon, setIcon, type IconName } from '../ui/icons';
import { el } from '../ui/knob';
import { search, type Searchable } from './search';

export interface MenuEntry extends Searchable {
  /** For its category, or for what it does. */
  icon: IconName;
  /** The whole name, when the pointer rests on it, if it may be too long to show. */
  title?: string;
  run: () => void;
  /** Deletes what the entry adds (`what` it is, with its name). */
  forget?: { what: string; run: () => void };
}

export interface MenuPlace extends Point {
  /** Which side of the point the menu keeps to, clear of it, if there is room. */
  side?: 'left' | 'right';
}

export interface MenuOptions {
  /** What to say when a search finds nothing. */
  none: string;
  /** What gets the keyboard back when the menu is closed with it. */
  opener?: HTMLElement | undefined;
}

interface Row {
  entry: MenuEntry;
  element: HTMLElement;
}

/** Height of an entry, in pixels. */
const ROW = 26;
const MAX_ROWS = 8;
/** The list is not made lower than this, however low the window. */
const MIN_ROWS = 3;
/** How far the menu is from a point it keeps clear of, in pixels. */
const CLEAR = 32;
/** Space left to the edges of the window. */
const MARGIN = 8;
/** Scrolling by this much, in pixels, moves on by one entry. */
const WHEEL_STEP = 30;

export class AddMenu {
  readonly element = el('div', 'rig-menu');
  /** Called when the menu goes away, before what was chosen is done. */
  onClose: () => void = () => undefined;

  private readonly field = el('input', 'rig-menu-search');
  private readonly frame = el('div', 'rig-menu-frame');
  private readonly list = el('div', 'rig-menu-list');
  private readonly empty = el('div', 'rig-menu-empty');
  /** What the highlighted entry does. */
  private readonly about = el('p', 'rig-menu-about');
  private entries: MenuEntry[] = [];
  private rows: Row[] = [];
  private current = 0;
  private wheel = 0;
  private place: MenuPlace = { x: 0, y: 0 };
  private opener: HTMLElement | null = null;
  /** Ends listening to the page, while the menu is open. */
  private listening: AbortController | null = null;

  constructor() {
    const { element, field, frame, list, empty, about } = this;
    // Not `auto`: the browser would close it as soon as the press that opens it ends.
    element.popover = 'manual';
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', 'Add a node');
    element.style.setProperty('--row', `${ROW}px`);
    list.id = 'rig-menu-list';
    list.setAttribute('role', 'grid');
    list.setAttribute('aria-label', 'What to add');
    field.type = 'text';
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.placeholder = 'Search';
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-label', 'Search what to add');
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-haspopup', 'grid');
    field.setAttribute('aria-expanded', 'true');
    field.setAttribute('aria-controls', list.id);
    empty.setAttribute('role', 'status');
    frame.append(list, empty);
    about.id = 'rig-menu-about';
    element.append(field, frame, about);

    field.addEventListener('input', () => {
      this.show();
    });
    element.addEventListener('keydown', (e) => {
      this.onKey(e);
    });
    element.addEventListener('focusout', (e) => {
      // The Tab key went past the end. (Without a target, it is the window that lost the focus.)
      if (e.relatedTarget instanceof Node && !element.contains(e.relatedTarget)) this.close();
    });
    // Anything but the field and the buttons leaves the keyboard where it is.
    element.addEventListener('mousedown', (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('input, button')) e.preventDefault();
    });
    // Nor does the browser's menu open over this one, but in the field.
    element.addEventListener('contextmenu', (e) => {
      if (e.target !== field) e.preventDefault();
    });
    list.addEventListener('pointermove', (e) => {
      // Not when it is the list that moves, under a pointer that rests.
      if (e.movementX !== 0 || e.movementY !== 0) this.highlight(this.rowOf(e.target));
    });
    list.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('button')) return;
      this.choose(this.rowOf(e.target));
    });
    list.addEventListener('scroll', () => {
      this.drawArrows();
    });
  }

  get isOpen(): boolean {
    return this.listening !== null;
  }

  /** Opens the menu at a point of the window. */
  open(entries: readonly MenuEntry[], place: MenuPlace, opts: MenuOptions): void {
    this.close();
    this.entries = [...entries];
    this.place = place;
    this.opener = opts.opener ?? null;
    this.empty.textContent = opts.none;
    this.field.value = '';
    this.wheel = 0;
    this.element.showPopover();
    this.show();
    this.fit();
    this.drawArrows();
    this.field.focus();
    this.listen();
  }

  close(): void {
    if (!this.listening) return;
    this.listening.abort();
    this.listening = null;
    this.element.hidePopover();
    this.onClose();
  }

  // ── The list ─────────────────────────────────────────────

  /** Lists what the search finds. */
  private show(): void {
    this.rows = search(this.entries, this.field.value).map((entry, i) => ({
      entry,
      element: this.drawRow(entry, i),
    }));
    this.list.replaceChildren(...this.rows.map((r) => r.element));
    this.list.scrollTop = 0;
    this.empty.hidden = this.rows.length > 0;
    this.list.hidden = this.rows.length === 0;
    this.field.removeAttribute('aria-activedescendant');
    this.about.textContent = '';
    this.highlight(0);
    this.drawArrows();
  }

  private drawRow(entry: MenuEntry, i: number): HTMLElement {
    const row = el('div', 'rig-menu-row');
    row.id = `rig-menu-row-${i}`;
    row.setAttribute('role', 'row');
    row.setAttribute('aria-selected', 'false');
    if (entry.title !== undefined) row.title = entry.title;
    const cell = el('div', 'rig-menu-entry');
    cell.setAttribute('role', 'gridcell');
    const category = el('span', 'rig-menu-category');
    category.textContent = entry.category;
    const name = el('span', 'rig-menu-name');
    name.textContent = entry.name;
    cell.append(kindIcon(entry.icon), category, ' ', name);
    row.append(cell);
    if (entry.forget) {
      const forget = el('div', 'rig-menu-forget');
      forget.setAttribute('role', 'gridcell');
      forget.append(this.forgetButton(entry, entry.forget));
      row.append(forget);
    }
    return row;
  }

  /** Deletes something on the second click. */
  private forgetButton(
    entry: MenuEntry,
    { what, run }: NonNullable<MenuEntry['forget']>,
  ): HTMLButtonElement {
    const b = el('button', 'rig-menu-x');
    b.type = 'button';
    let armed = false;
    const arm = (on: boolean) => {
      armed = on;
      setIcon(b, 'trash', `${on ? 'Really delete' : 'Delete'} ${what}`);
      if (on) b.textContent = 'SURE?';
    };
    arm(false);
    b.title = `Delete ${what}`;
    b.addEventListener('blur', () => {
      arm(false);
    });
    b.addEventListener('click', () => {
      if (!armed) {
        arm(true);
        b.focus(); // not every browser does that on a click
        return;
      }
      this.entries = this.entries.filter((e) => e !== entry);
      this.field.focus();
      const at = this.current;
      this.show();
      this.highlight(Math.min(at, this.rows.length - 1));
      run();
    });
    return b;
  }

  private rowOf(target: EventTarget | null): number {
    const row = target instanceof Element ? target.closest('.rig-menu-row') : null;
    return this.rows.findIndex((r) => r.element === row);
  }

  private highlight(i: number): void {
    const row = this.rows[i];
    if (!row) return;
    const was = this.rows[this.current];
    if (was !== row) {
      was?.element.classList.remove('is-on');
      was?.element.setAttribute('aria-selected', 'false');
      was?.element.removeAttribute('aria-describedby');
      // A button that is about to delete something else gives up.
      if (was?.element.contains(document.activeElement)) this.field.focus();
    }
    this.current = i;
    row.element.classList.add('is-on');
    row.element.setAttribute('aria-selected', 'true');
    this.about.textContent = row.entry.about ?? '';
    row.element.setAttribute('aria-describedby', this.about.id);
    this.field.setAttribute('aria-activedescendant', row.element.id);
    const { list } = this;
    const first = list.scrollTop / ROW;
    const seen = Math.max(1, Math.floor(list.clientHeight / ROW));
    if (i < first) list.scrollTop = i * ROW;
    else if (i >= first + seen) list.scrollTop = (i - seen + 1) * ROW;
  }

  /** Moves the highlight by so many entries. */
  private step(by: number): void {
    this.highlight(Math.max(0, Math.min(this.rows.length - 1, this.current + by)));
  }

  private choose(i: number): void {
    const row = this.rows[i];
    if (!row) return;
    this.closeWithKeyboard();
    row.entry.run();
  }

  private closeWithKeyboard(): void {
    this.close();
    this.opener?.focus();
  }

  /** Whether there is more than the list shows, above and below. */
  private drawArrows(): void {
    const { scrollTop, clientHeight, scrollHeight } = this.list;
    this.frame.classList.toggle('has-above', scrollTop > 1);
    this.frame.classList.toggle('has-below', scrollTop + clientHeight < scrollHeight - 1);
  }

  // ── In the window ────────────────────────────────────────

  /** As high as there is room for, and inside the window. */
  private fit(): void {
    const { element, place } = this;
    const rest = element.offsetHeight - this.list.offsetHeight;
    const room = Math.floor((window.innerHeight - 2 * MARGIN - rest) / ROW);
    const rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, room));
    element.style.setProperty('--rows', String(rows));
    const { offsetWidth: w, offsetHeight: h } = element;
    const inside = (v: number, size: number, end: number) =>
      Math.max(MARGIN, Math.min(v, end - size - MARGIN));
    const { side } = place;
    const left = place.x - CLEAR - w;
    const right = place.x + CLEAR;
    const isLeft =
      side === 'left' ? left >= MARGIN : right + w > window.innerWidth - MARGIN && left >= MARGIN;
    const x = side === undefined ? place.x : isLeft ? left : right;
    const y = side === undefined ? place.y : place.y - CLEAR;
    element.style.left = `${inside(x, w, window.innerWidth)}px`;
    element.style.top = `${inside(y, h, window.innerHeight)}px`;
  }

  private listen(): void {
    this.listening = new AbortController();
    const { signal } = this.listening;
    const outside = (e: Event) => !(e.target instanceof Node && this.element.contains(e.target));
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (outside(e)) this.close();
      },
      { capture: true, signal },
    );
    // Also when the keyboard is nowhere, after a click on nothing.
    document.addEventListener(
      'keydown',
      (e) => {
        if (outside(e)) this.onKey(e);
      },
      { capture: true, signal },
    );
    window.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onWheel(e);
      },
      { capture: true, passive: false, signal },
    );
    window.addEventListener(
      'resize',
      () => {
        this.fit();
        this.step(0);
        this.drawArrows();
      },
      { signal },
    );
  }

  private onWheel(e: WheelEvent): void {
    this.wheel += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : WHEEL_STEP);
    // One entry for each notch of a wheel; a touchpad moves in many small steps.
    if (Math.abs(this.wheel) < WHEEL_STEP) return;
    this.step(Math.sign(this.wheel));
    this.wheel = 0;
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const page = Math.max(1, Math.floor(this.list.clientHeight / ROW) - 1);
    const steps: Readonly<Record<string, number>> = {
      ArrowUp: -1,
      ArrowDown: 1,
      PageUp: -page,
      PageDown: page,
    };
    const by = steps[e.key];
    if (by !== undefined) this.step(by);
    else if (e.key === 'Escape') this.closeWithKeyboard();
    else if (e.key === 'Enter' && e.target === this.field) this.choose(this.current);
    else return;
    e.preventDefault();
  }
}
