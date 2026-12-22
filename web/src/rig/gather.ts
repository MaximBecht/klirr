// The bar on the canvas while taps add to the selection: how one selects several without a
// keyboard. It says how it goes on, and ends it.

import { setLabel } from '../ui/icons';
import { el } from '../ui/knob';

export class GatherBar {
  readonly element = el('div', 'rig-gather');
  private readonly text = el('span');

  constructor(onDone: () => void) {
    const { element, text } = this;
    element.hidden = true;
    text.setAttribute('role', 'status');
    const done = el('button', 'btn btn--ghost');
    done.type = 'button';
    setLabel(done, 'check', 'DONE');
    done.addEventListener('click', onDone);
    element.append(text, done);
    // It lies on the canvas, but what is done to it is not meant for that.
    for (const type of ['pointerdown', 'dblclick', 'contextmenu']) {
      element.addEventListener(type, (e) => {
        e.stopPropagation();
      });
    }
  }

  /** Shows how many are selected; null hides it. */
  show(count: number | null): void {
    this.element.hidden = count === null;
    if (count === null) return;
    const text = `${count} selected. Tap others to add them, then hold one for the menu.`;
    // Said again only when it has changed.
    if (this.text.textContent !== text) this.text.textContent = text;
  }
}
