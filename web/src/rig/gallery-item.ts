// A preset in the gallery: a card, or a row of the list. Both are the same elements, which the
// stylesheet puts in their places. The user's own turn into a form to change their name and tags.

import { MAX_NAME } from '../presets';
import { setIcon, setLabel } from '../ui/icons';
import { el } from '../ui/knob';
import type { PresetEntry } from './gallery-filter';
import { TagField } from './tag-field';

export interface ItemActions {
  /** Opens a preset, to work with it. */
  open: (id: string) => void;
  /** Opens a preset and plays it, while the gallery stays. */
  listen: (id: string) => void;
  stop: () => void;
  remove: (id: string) => void;
  setFavourite: (id: string, isFavourite: boolean) => void;
  /** Gives it another name and other tags. Returns what is wrong with them, or null. */
  edit: (id: string, name: string, tags: readonly string[]) => string | null;
}

const ARM_MS = 3000;

export class PresetItem {
  readonly element = el('article', 'gallery-card');
  private readonly picture = button('gallery-picture');
  private readonly name = el('h4', 'gallery-name');
  private readonly style = el('span', 'gallery-style');
  private readonly about = el('p', 'gallery-about');
  private readonly tags = el('p', 'gallery-tags');
  private readonly star = button('gallery-star');
  private readonly listen = button('btn btn--ghost gallery-listen');
  private readonly buttons = el('div', 'gallery-buttons');
  /** To edit it, if it is the user's own. */
  private pen: HTMLButtonElement | null = null;
  private form: HTMLFormElement | null = null;
  private plays = false;
  private isDrawn = false;

  constructor(
    private entry: PresetEntry,
    private readonly on: ItemActions,
    /** The tags to choose from. */
    private readonly knownTags: () => readonly string[],
  ) {
    const { element, picture, star, listen, buttons } = this;
    // The button below does the same, and says so.
    picture.tabIndex = -1;
    picture.setAttribute('aria-hidden', 'true');
    picture.addEventListener('click', () => {
      this.open();
    });
    star.setAttribute('aria-label', 'Favourite');
    setIcon(star, 'star', 'Favourite');
    star.addEventListener('click', () => {
      this.on.setFavourite(this.id, !this.entry.isFavourite);
    });
    listen.title = 'Puts it on the canvas and plays a guitar through it: no guitar needed';
    listen.addEventListener('click', () => {
      this.toggle();
    });
    const open = button('btn btn--ghost');
    open.textContent = 'OPEN';
    open.title = 'Puts it on the canvas. Undo brings your rig back.';
    open.addEventListener('click', () => {
      this.open();
    });
    buttons.append(listen, open);
    if (entry.place === 'own') {
      const pen = button('btn btn--ghost btn--icon gallery-edit');
      setIcon(pen, 'rename', 'EDIT');
      pen.title = 'Change its name and tags (F2)';
      pen.addEventListener('click', () => {
        this.edit();
      });
      this.pen = pen;
      buttons.append(pen, this.deleteButton());
    }
    const head = el('div', 'gallery-head');
    head.append(this.name, this.style);
    const more = el('div', 'gallery-more');
    more.append(this.about, this.tags);
    const text = el('div', 'gallery-text');
    text.append(head, more);
    element.append(picture, text, star, buttons);
    this.setReachable(false);
    this.setPlaying(false, true);
    this.render();
  }

  get id(): string {
    return this.entry.id;
  }

  /** Shows what is known of it now. Returns whether its picture has to be drawn again. */
  update(entry: PresetEntry): boolean {
    const isOther = entry.source !== this.entry.source;
    if (isOther) this.clearPicture();
    this.entry = entry;
    this.render();
    return isOther;
  }

  /** Draws the picture, unless it is there. */
  draw(picture: (source: object) => Element): void {
    if (this.isDrawn) return;
    this.isDrawn = true;
    this.picture.replaceChildren(picture(this.entry.source));
  }

  clearPicture(): void {
    this.isDrawn = false;
    this.picture.replaceChildren();
  }

  /** Marks it as the one on the canvas. */
  setCurrent(isCurrent: boolean): void {
    this.element.classList.toggle('is-current', isCurrent);
    if (isCurrent) this.element.setAttribute('aria-current', 'true');
    else this.element.removeAttribute('aria-current');
  }

  setPlaying(plays: boolean, force = false): void {
    if (plays === this.plays && !force) return;
    this.plays = plays;
    this.element.classList.toggle('is-playing', plays);
    if (plays) setLabel(this.listen, 'stop', 'STOP');
    else setLabel(this.listen, 'play', 'LISTEN');
  }

  /** Whether Tab gets to it. It gets to one of all: there may be hundreds. */
  setReachable(isReachable: boolean): void {
    const tabIndex = isReachable ? 0 : -1;
    this.element.tabIndex = tabIndex;
    for (const b of [this.star, ...this.buttons.querySelectorAll('button')]) b.tabIndex = tabIndex;
  }

  open(): void {
    this.on.open(this.id);
  }

  /** Plays it, or stops it. */
  toggle(): void {
    if (this.plays) this.on.stop();
    else if (this.entry.canListen) this.on.listen(this.id);
  }

  private render(): void {
    const { name, style, note, about, tags, isFavourite, canListen } = this.entry;
    this.element.setAttribute('aria-label', name);
    this.picture.title = `Open ${name}`;
    this.name.textContent = name;
    this.style.textContent = note || style;
    this.about.textContent = about;
    this.about.title = about;
    this.tags.replaceChildren(
      ...tags.map((tag) => {
        const e = el('span', 'gallery-tag');
        e.textContent = tag;
        return e;
      }),
    );
    this.tags.hidden = tags.length === 0;
    this.star.setAttribute('aria-pressed', String(isFavourite));
    this.star.title = isFavourite ? 'Take it out of the favourites' : 'Make it a favourite';
    this.listen.hidden = !canListen;
  }

  /** Turns it into a form for its name and tags; nothing happens if it is not the user's. */
  edit(): void {
    if (!this.pen || this.form) return;
    const name = el('input', 'text-input');
    name.type = 'text';
    name.maxLength = MAX_NAME;
    name.value = this.entry.name;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.setAttribute('aria-label', 'Name');
    const tags = new TagField('Tags');
    tags.set(this.entry.tags);
    tags.suggest(this.knownTags());
    const problem = el('p', 'gallery-problem');
    problem.setAttribute('role', 'alert');
    const save = button('btn btn--ghost gallery-done');
    save.type = 'submit';
    save.textContent = 'DONE';
    const cancel = button('btn btn--ghost');
    cancel.textContent = 'CANCEL';
    cancel.addEventListener('click', () => {
      this.endEdit();
    });
    const buttons = el('div', 'gallery-form-buttons');
    buttons.append(save, cancel);
    const form = el('form', 'gallery-form');
    form.append(name, tags.element, problem, buttons);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const wrong = this.on.edit(this.id, name.value, tags.value);
      problem.textContent = wrong ?? '';
      if (wrong === null) this.endEdit();
      else name.focus();
    });
    form.addEventListener('keydown', (e) => {
      // Only the form: the next one closes the window.
      if (e.key !== 'Escape') return;
      e.preventDefault();
      this.endEdit();
    });
    this.form = form;
    this.element.classList.add('is-editing');
    this.element.append(form);
    name.focus();
    name.select();
  }

  /** Puts the form away, without a change. */
  endEdit(): void {
    if (!this.form) return;
    const hadFocus = this.form.contains(document.activeElement);
    this.form.remove();
    this.form = null;
    this.element.classList.remove('is-editing');
    if (hadFocus) this.pen?.focus();
  }

  /** Deletes at the second click. */
  private deleteButton(): HTMLButtonElement {
    const b = button('btn btn--ghost btn--icon gallery-delete');
    b.addEventListener('click', () => {
      if (b.classList.contains('is-armed')) {
        this.on.remove(this.id);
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
    return b;
  }
}

function button(className: string): HTMLButtonElement {
  const b = el('button', className);
  b.type = 'button';
  return b;
}
