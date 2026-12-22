// The menu of a lane's jack: its name, and a button to remove it. Without the button, it asks for
// the name of the lane.

import type { Point } from '../graph';
import { el } from '../ui/knob';

export interface JackMenuOptions {
  /** What is named, for assistive technology. */
  what: string;
  /** What the field is called. */
  field: string;
  label: string;
  /** How long the name may be. */
  max: number;
  rename: (label: string) => void;
  remove?: () => void;
}

/** How far below the pointer the menu opens, clear of the jack. */
const BELOW = 14;
/** Space left to the edges of the window. */
const MARGIN = 8;

/** What gets the keyboard back. */
type Focusable = Pick<HTMLElement, 'focus'>;

export class JackMenu {
  readonly element = el('div', 'rig-jack-menu');
  private readonly field = el('input', 'text-input rig-text');
  private readonly remove = el('button', 'btn btn--ghost');
  private options: JackMenuOptions | null = null;
  private opener: Focusable | null = null;
  /** Ends listening to the page, while the menu is open. */
  private listening: AbortController | null = null;

  constructor() {
    const { element, field, remove } = this;
    // Not `auto`: the browser would close it as soon as the press that opens it ends.
    element.popover = 'manual';
    element.setAttribute('role', 'group');
    field.type = 'text';
    remove.type = 'button';
    remove.textContent = 'REMOVE JACK';
    remove.addEventListener('click', () => {
      const { options } = this;
      this.close(false);
      options?.remove?.();
    });
    element.append(field, remove);
    element.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') this.close(false);
      else if (e.key === 'Enter' && e.target === field) this.close(true);
      else return;
      e.preventDefault();
      this.opener?.focus();
    });
    element.addEventListener('focusout', (e) => {
      // The Tab key went past the end.
      if (e.relatedTarget instanceof Node && !element.contains(e.relatedTarget)) this.close(true);
    });
    element.addEventListener('contextmenu', (e) => {
      if (e.target !== field) e.preventDefault();
    });
  }

  /** Opens the menu at a point of the window; `opener` gets the keyboard back. */
  open(at: Point, opener: Focusable | null, options: JackMenuOptions): void {
    this.close(true);
    const { element, field, remove } = this;
    this.options = options;
    this.opener = opener;
    element.setAttribute('aria-label', options.what);
    field.setAttribute('aria-label', options.field);
    field.maxLength = options.max;
    field.value = options.label;
    remove.hidden = options.remove === undefined;
    element.showPopover();
    const inside = (v: number, size: number, end: number) =>
      Math.max(MARGIN, Math.min(v, end - size - MARGIN));
    element.style.left = `${inside(at.x, element.offsetWidth, window.innerWidth)}px`;
    element.style.top = `${inside(at.y + BELOW, element.offsetHeight, window.innerHeight)}px`;
    field.select();
    this.listening = new AbortController();
    const { signal } = this.listening;
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!(e.target instanceof Node && element.contains(e.target))) this.close(true);
      },
      { capture: true, signal },
    );
  }

  /** Closes the menu; `keep` gives the jack the name in the field. */
  private close(keep: boolean): void {
    if (!this.listening || !this.options) return;
    const { options } = this;
    this.listening.abort();
    this.listening = null;
    this.options = null;
    this.element.hidePopover();
    if (keep) options.rename(this.field.value);
  }
}
