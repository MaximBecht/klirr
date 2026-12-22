// The menus in the row above the rig: everything that can be done with it, with the keys that do the
// same. What is used all the time has a button in the toolbar as well.

import { el } from '../ui/knob';
import { ContextMenu, type ContextEntry } from './context-menu';

export interface BarMenu {
  name: string;
  /** What is in it now, with a line between the groups. */
  groups: () => ContextEntry[][];
}

export class MenuBar {
  /** One for each menu, in the order in which they stand. */
  readonly buttons: readonly HTMLButtonElement[];
  private readonly menu = new ContextMenu();
  /** The menu that is open. */
  private at: number | null = null;

  constructor(private readonly menus: readonly BarMenu[]) {
    this.buttons = menus.map(({ name }, i) => {
      const b = el('button', 'menu-item');
      b.type = 'button';
      b.textContent = name.toUpperCase();
      b.setAttribute('aria-haspopup', 'menu');
      b.setAttribute('aria-expanded', 'false');
      // The keyboard stays in the open menu, which would close without it.
      b.addEventListener('mousedown', (e) => {
        if (this.at !== null) e.preventDefault();
      });
      b.addEventListener('click', (e) => {
        if (this.at === i) this.menu.close();
        else this.open(i, e.detail === 0);
      });
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown') return;
        e.preventDefault();
        this.open(i, true);
      });
      // With one of them open, the others open as the pointer gets there.
      b.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse' && this.at !== null && this.at !== i) this.open(i, false);
      });
      return b;
    });
  }

  /** The open menu; it has to be on the page. */
  get element(): HTMLElement {
    return this.menu.element;
  }

  /** Brings the keys in the open menu up to date. */
  showKeys(): void {
    this.menu.showKeys();
  }

  private open(i: number, byKeyboard: boolean): void {
    const [menu, button] = [this.menus[i], this.buttons[i]];
    if (!menu || !button) return;
    const { left, bottom } = button.getBoundingClientRect();
    this.menu.open({ x: left, y: bottom }, menu.name, menu.groups(), {
      byKeyboard,
      back: () => {
        button.focus();
      },
      openers: this.buttons,
      onClose: () => {
        this.at = null;
        this.mark(button, false);
      },
      onSide: (by) => {
        const n = this.menus.length;
        this.open((i + by + n) % n, true);
      },
    });
    this.at = i;
    this.mark(button, true);
  }

  private mark(button: HTMLButtonElement, isOpen: boolean): void {
    button.classList.toggle('is-open', isOpen);
    button.setAttribute('aria-expanded', String(isOpen));
  }
}
