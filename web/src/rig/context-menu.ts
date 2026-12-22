// A menu: of a right click, with what can be done with what is under the pointer, or of the row above
// the rig. It is for the keyboard as well: arrow keys, Home and End move, a letter jumps to the next entry that starts
// with it, and Escape or Tab gives the keyboard back.

import './context-menu.css';

import type { Point } from '../graph';
import { icon, type IconName } from '../ui/icons';
import type { Shortcut } from '../ui/keys';
import { el } from '../ui/knob';

export interface ContextEntry {
  icon: IconName;
  name: string;
  /** The keys that do the same, as they are now. */
  keys?: () => Shortcut | undefined;
  /** Whether there is nothing for it to do now. */
  disabled?: boolean;
  /** Whether it takes something away. */
  danger?: boolean;
  /** For what is on or off: which of the two it is. */
  checked?: boolean;
  run: () => void;
}

/** How the menu was opened. */
export interface MenuOrigin {
  /** With the keyboard, which then starts at the first entry. */
  byKeyboard: boolean;
  /** Gives the keyboard back to what had it. */
  back: () => void;
  /** Buttons that open and close it themselves: a press there is not one beside the menu. */
  openers?: readonly HTMLElement[];
  onClose?: () => void;
  /** For a menu among others: goes to the one before it, or after it. */
  onSide?: (by: 1 | -1) => void;
}

/** Space left to the edges of the window. */
const MARGIN = 8;

export class ContextMenu {
  readonly element = el('div', 'rig-context');
  private items: { element: HTMLButtonElement; keys: HTMLElement; entry: ContextEntry }[] = [];
  private origin: MenuOrigin | null = null;
  /** Ends listening to the page, while the menu is open. */
  private listening: AbortController | null = null;

  constructor() {
    const { element } = this;
    // Not `auto`: the browser would close it as soon as the press that opens it ends.
    element.popover = 'manual';
    element.tabIndex = -1;
    element.setAttribute('role', 'menu');
    element.addEventListener('keydown', (e) => {
      if (this.onKey(e)) e.preventDefault();
    });
    element.addEventListener('focusout', (e) => {
      // (Without a target, it is the window that lost the focus.)
      if (e.relatedTarget instanceof Node && !element.contains(e.relatedTarget)) this.close();
    });
    // A press beside the entries leaves the keyboard where it is.
    element.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    element.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
    // The highlight follows the pointer, and goes with it.
    element.addEventListener('pointermove', (e) => {
      const on = this.items.find(
        (i) => e.target instanceof Node && i.element.contains(e.target),
      )?.element;
      if (on?.ariaDisabled === 'true' || !on) element.focus();
      else if (on !== element.ownerDocument.activeElement) on.focus();
    });
    element.addEventListener('pointerleave', () => {
      if (this.listening) element.focus();
    });
  }

  /** Opens the menu at a point of the window; between the groups of entries is a line. */
  open(
    at: Point,
    label: string,
    groups: readonly (readonly ContextEntry[])[],
    origin: MenuOrigin,
  ): void {
    this.close();
    this.origin = origin;
    this.items = [];
    const { element } = this;
    element.setAttribute('aria-label', label);
    element.replaceChildren();
    for (const group of groups) {
      if (group.length === 0) continue;
      if (this.items.length > 0) {
        const line = el('div', 'rig-context-line');
        line.setAttribute('role', 'separator');
        element.append(line);
      }
      for (const entry of group) {
        const item = this.draw(entry);
        this.items.push(item);
        element.append(item.element);
      }
    }
    this.showKeys();
    element.showPopover();
    this.fit(at);
    if (origin.byKeyboard) this.step(0, 1);
    else element.focus();
    this.listen();
  }

  /** Brings the keys beside the entries up to date. */
  showKeys(): void {
    for (const { element, keys, entry } of this.items) {
      const { text = '', aria } = entry.keys?.() ?? {};
      keys.textContent = text;
      keys.hidden = text === '';
      if (aria === undefined) element.removeAttribute('aria-keyshortcuts');
      else element.setAttribute('aria-keyshortcuts', aria);
    }
  }

  private draw(entry: ContextEntry): (typeof this.items)[number] {
    const item = el('button', 'rig-context-entry');
    item.type = 'button';
    item.tabIndex = -1;
    item.setAttribute('role', entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (entry.checked !== undefined) item.setAttribute('aria-checked', String(entry.checked));
    // Not `disabled`: a screen reader is to find it, and say so.
    if (entry.disabled) item.setAttribute('aria-disabled', 'true');
    if (entry.danger) item.classList.add('is-danger');
    const name = el('span', 'rig-context-name');
    name.textContent = entry.name;
    const keys = el('span', 'rig-context-keys');
    keys.setAttribute('aria-hidden', 'true');
    item.append(icon(entry.icon), name, keys);
    if (entry.checked) item.append(icon('check'));
    item.addEventListener('click', () => {
      if (entry.disabled) return;
      this.closeWithKeyboard();
      entry.run();
    });
    return { element: item, keys, entry };
  }

  close(): void {
    if (!this.listening) return;
    this.listening.abort();
    this.listening = null;
    this.element.hidePopover();
    this.origin?.onClose?.();
  }

  private closeWithKeyboard(): void {
    this.close();
    this.origin?.back();
  }

  /** At the point, on the side of it where there is room, and inside the window. */
  private fit(at: Point): void {
    const { element } = this;
    const { clientWidth, clientHeight } = element.ownerDocument.documentElement;
    const place = (v: number, size: number, end: number) =>
      Math.max(MARGIN, v + size <= end - MARGIN ? v : Math.min(v, end - MARGIN) - size);
    // Below a button it only moves over, to stay below it.
    const left = this.origin?.openers
      ? Math.max(MARGIN, Math.min(at.x, clientWidth - MARGIN - element.offsetWidth))
      : place(at.x, element.offsetWidth, clientWidth);
    element.style.left = `${left}px`;
    element.style.top = `${place(at.y, element.offsetHeight, clientHeight)}px`;
  }

  private listen(): void {
    this.listening = new AbortController();
    const { signal } = this.listening;
    const { element } = this;
    const closeOutside = (e: Event) => {
      const { target } = e;
      const own = [element, ...(this.origin?.openers ?? [])];
      if (!(target instanceof Node && own.some((o) => o.contains(target)))) this.close();
    };
    const page = element.ownerDocument;
    page.addEventListener('pointerdown', closeOutside, { capture: true, signal });
    page.addEventListener('wheel', closeOutside, { capture: true, passive: true, signal });
    page.defaultView?.addEventListener(
      'resize',
      () => {
        this.close();
      },
      { signal },
    );
  }

  private onKey(e: KeyboardEvent): boolean {
    const { items } = this;
    const now = items.findIndex((i) => i.element === this.element.ownerDocument.activeElement);
    switch (e.key) {
      case 'ArrowDown':
        return this.step(now + 1, 1);
      case 'ArrowUp':
        return this.step(now < 0 ? items.length - 1 : now - 1, -1);
      case 'Home':
        return this.step(0, 1);
      case 'End':
        return this.step(items.length - 1, -1);
      case 'ArrowLeft':
      case 'ArrowRight':
        this.origin?.onSide?.(e.key === 'ArrowLeft' ? -1 : 1);
        return true;
      case 'Escape':
      case 'Tab':
        this.closeWithKeyboard();
        return true;
    }
    if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return false;
    const starts = (i: number) =>
      items[i]?.entry.name.toLowerCase().startsWith(e.key.toLowerCase());
    const next = items.map((_, i) => (now + 1 + i) % items.length).find(starts);
    if (next !== undefined) items[next]?.element.focus();
    return true;
  }

  /** Goes to the entry `i`, or the next one in this direction that can be chosen, around the end. */
  private step(i: number, by: 1 | -1): boolean {
    const { items } = this;
    const n = items.length;
    for (let k = 0; k < n; k++) {
      const item = items[(i + by * k + n) % n];
      if (!item || item.entry.disabled) continue;
      item.element.focus();
      break;
    }
    return true;
  }
}
