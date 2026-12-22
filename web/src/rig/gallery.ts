// The presets, as cards: what comes with Klirr and what the user has saved, each with a picture of
// its rig, and a button to hear it at once.

import './gallery.css';

import { setIcon, setLabel } from '../ui/icons';
import { el } from '../ui/knob';

export interface PresetCard {
  id: string;
  name: string;
  /** The kind of sound, or of preset. */
  style: string;
  about: string;
  picture: Element | null;
  /** Whether there is a sample player in it, to hear it without a guitar. */
  canListen: boolean;
  canRemove: boolean;
}

export interface GalleryActions {
  /** Opens a preset, to work with it. */
  open: (id: string) => void;
  /** Opens a preset and plays it, while the gallery stays. */
  listen: (id: string) => void;
  stop: () => void;
  remove: (id: string) => void;
}

const ARM_MS = 3000;

export class PresetGallery {
  readonly element = el('div', 'gallery');
  private readonly builtIn = el('div', 'gallery-cards gallery-cards--built-in');
  private readonly own = el('div', 'gallery-cards');
  private readonly none = el('p', 'settings-note');
  /** By preset: its card, and the button that plays it. */
  private readonly cards = new Map<string, { card: HTMLElement; listen: HTMLButtonElement }>();
  private current: string | null = null;
  private playing = false;

  constructor(private readonly on: GalleryActions) {
    this.none.textContent =
      'None yet. Change anything on the canvas, then name it below: it appears here.';
    this.element.append(
      heading('READY TO PLAY'),
      this.builtIn,
      heading('YOUR PRESETS'),
      this.own,
      this.none,
    );
  }

  show(builtIn: readonly PresetCard[], own: readonly PresetCard[]): void {
    this.cards.clear();
    this.builtIn.replaceChildren(...builtIn.map((p) => this.card(p)));
    this.own.replaceChildren(...own.map((p) => this.card(p)));
    this.own.hidden = own.length === 0;
    this.none.hidden = own.length > 0;
    this.mark();
  }

  /** Says which preset is on the canvas, if one is. */
  setCurrent(id: string | null): void {
    this.current = id;
    this.mark();
  }

  /** Says whether the rig plays a sample. */
  setPlaying(playing: boolean): void {
    if (playing === this.playing) return;
    this.playing = playing;
    this.mark();
  }

  private mark(): void {
    for (const [id, { card, listen }] of this.cards) {
      const isCurrent = id === this.current;
      const plays = isCurrent && this.playing;
      card.classList.toggle('is-current', isCurrent);
      card.classList.toggle('is-playing', plays);
      if (isCurrent) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
      if (plays) setLabel(listen, 'stop', 'STOP');
      else setLabel(listen, 'play', 'LISTEN');
    }
  }

  private card(p: PresetCard): HTMLElement {
    const card = el('article', 'gallery-card');
    card.setAttribute('aria-label', p.name);
    const picture = el('button', 'gallery-picture');
    picture.type = 'button';
    picture.title = `Open ${p.name}`;
    // The button below does the same, and says so.
    picture.tabIndex = -1;
    picture.setAttribute('aria-hidden', 'true');
    if (p.picture) picture.append(p.picture);
    picture.addEventListener('click', () => {
      this.on.open(p.id);
    });
    const name = el('h4', 'gallery-name');
    name.textContent = p.name;
    const style = el('span', 'gallery-style');
    style.textContent = p.style;
    const head = el('div', 'gallery-head');
    head.append(name, style);
    const about = el('p', 'gallery-about');
    about.textContent = p.about;

    const listen = button('LISTEN', () => {
      if (this.playing && this.current === p.id) this.on.stop();
      else this.on.listen(p.id);
    });
    listen.classList.add('gallery-listen');
    listen.title = 'Puts it on the canvas and plays a guitar through it: no guitar needed';
    listen.hidden = !p.canListen;
    const open = button('OPEN', () => {
      this.on.open(p.id);
    });
    open.title = 'Puts it on the canvas. Undo brings your rig back.';
    const buttons = el('div', 'gallery-buttons');
    buttons.append(listen, open);
    if (p.canRemove) buttons.append(this.deleteButton(p.id));
    card.append(picture, head, about, buttons);
    this.cards.set(p.id, { card, listen });
    return card;
  }

  /** Deletes at the second click. */
  private deleteButton(id: string): HTMLButtonElement {
    const b = button('', () => {
      if (b.classList.contains('is-armed')) {
        this.on.remove(id);
        return;
      }
      b.classList.add('is-armed');
      b.removeAttribute('aria-label');
      b.textContent = 'SURE?';
      setTimeout(() => {
        b.classList.remove('is-armed');
        setIcon(b, 'trash', 'DELETE');
      }, ARM_MS);
    });
    setIcon(b, 'trash', 'DELETE');
    b.title = 'Delete this preset';
    b.classList.add('btn--icon', 'gallery-delete');
    return b;
  }
}

function heading(text: string): HTMLElement {
  const e = el('h3', 'settings-heading');
  e.textContent = text;
  return e;
}

function button(text: string, run: () => void): HTMLButtonElement {
  const b = el('button', 'btn btn--ghost');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', run);
  return b;
}
