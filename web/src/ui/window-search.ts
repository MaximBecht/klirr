// The search field of a window with pages, and the results that drop down below it: under each
// page what was found on it. A page with a single result is one entry, of two lines.

import {
  findSettings,
  markWords,
  type FoundEntry,
  type FoundPage,
  type SearchPage,
} from './find-settings';
import { icon, type IconName } from './icons';
import { el } from './knob';

export interface IndexedPage extends SearchPage {
  icon: IconName;
}

export interface WindowSearchOptions {
  /** The name of the window. */
  name: string;
  /** What to say when nothing is found. */
  nothing: string;
  /** What there is to find, as of now. */
  index: () => readonly IndexedPage[];
  /** Goes to a page, or to an entry of it; both by number. */
  choose: (page: number, entry: number | null) => void;
}

export class WindowSearch {
  readonly element = el('div', 'window-finder');
  private readonly field = el('input', 'window-search');
  private readonly results = el('div', 'window-results');
  private readonly list = el('div');
  private readonly none = el('p', 'window-none');
  /** The results, from the top down, and what choosing each does. */
  private rows: { element: HTMLElement; run: () => void }[] = [];
  private active = 0;

  constructor(private readonly options: WindowSearchOptions) {
    const { element, field, results, list, none } = this;
    const name = options.name.toLowerCase();
    list.id = `${name}-results`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Results');
    none.setAttribute('role', 'status');
    results.hidden = true;
    results.append(list, none);
    // The field keeps the focus: without it, the results go away.
    results.addEventListener('pointerdown', (e) => {
      e.preventDefault();
    });

    field.type = 'search';
    field.placeholder = 'Search';
    field.spellcheck = false;
    field.autocomplete = 'off';
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-label', `Search ${name}`);
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-controls', list.id);
    field.setAttribute('aria-expanded', 'false');
    field.addEventListener('input', () => {
      this.show();
    });
    field.addEventListener('focus', () => {
      field.select();
      this.show();
    });
    field.addEventListener('blur', () => {
      this.hide();
    });
    field.addEventListener('keydown', (e) => {
      this.onKey(e);
    });
    element.append(field, results);
  }

  /** Forgets what was searched for. */
  clear(): void {
    this.field.value = '';
    this.hide();
  }

  private get isOpen(): boolean {
    return !this.results.hidden;
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.isOpen) {
      // Only the results: the next one closes the window.
      this.hide();
    } else if (e.key === 'Escape') {
      // The browser would only empty the field with it, and the window would stay.
      this.clear();
      return;
    } else if (e.key === 'Enter') {
      this.rows[this.active]?.run();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!this.isOpen) this.show();
      else this.activate(this.active + (e.key === 'ArrowDown' ? 1 : -1));
    } else {
      return;
    }
    e.preventDefault();
  }

  private hide(): void {
    this.results.hidden = true;
    this.list.replaceChildren();
    this.none.textContent = '';
    this.rows = [];
    this.field.setAttribute('aria-expanded', 'false');
    this.field.removeAttribute('aria-activedescendant');
  }

  private show(): void {
    const query = this.field.value;
    if (query.trim() === '') {
      this.hide();
      return;
    }
    const pages = this.options.index();
    const found = findSettings(pages, query);
    this.rows = [];
    this.list.replaceChildren(
      ...found.flatMap((f) => {
        const page = pages[f.page];
        return page ? [this.group(f, page, query)] : [];
      }),
    );
    this.none.textContent = found.length === 0 ? this.options.nothing : '';
    this.results.hidden = false;
    this.results.scrollTop = 0;
    this.field.setAttribute('aria-expanded', 'true');
    this.activate(0);
  }

  /** A page with its results below it. */
  private group(found: FoundPage, page: IndexedPage, query: string): HTMLElement {
    const group = el('div', 'window-result-group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', page.title);
    const [first, ...more] = found.entries;
    const title = el('span', 'window-result-title');
    title.append(...marked(page.title, query));
    const head = el('div', 'window-result window-result--page');
    head.append(icon(page.icon), title);
    if (first && more.length === 0 && !found.isMatch) {
      head.append(this.line(first, page, query));
      group.append(this.row(head, found.page, first.entry));
      return group;
    }
    group.append(this.row(head, found.page, null));
    for (const entry of found.entries) {
      const e = el('div', 'window-result');
      e.append(this.line(entry, page, query));
      group.append(this.row(e, found.page, entry.entry));
    }
    return group;
  }

  /** What a result is called, and the words around what was found, if that was not in the name. */
  private line({ entry, excerpt }: FoundEntry, page: IndexedPage, query: string): HTMLElement {
    const e = el('span', 'window-result-line');
    e.append(...marked(page.entries[entry]?.title ?? '', query));
    if (excerpt !== '') {
      const more = el('span', 'window-result-excerpt');
      more.append(...marked(excerpt, query, true));
      e.append(' ', more);
    }
    return e;
  }

  private row(element: HTMLElement, page: number, entry: number | null): HTMLElement {
    const at = this.rows.length;
    element.id = `${this.list.id}-${at}`;
    element.setAttribute('role', 'option');
    const run = () => {
      this.hide();
      this.options.choose(page, entry);
    };
    element.addEventListener('click', run);
    element.addEventListener('pointermove', () => {
      if (at !== this.active) this.activate(at, false);
    });
    this.rows.push({ element, run });
    return element;
  }

  /** Highlights a result, which Enter then chooses. After the last one comes the first. */
  private activate(at: number, scroll = true): void {
    const n = this.rows.length;
    this.active = n === 0 ? 0 : (at + n) % n;
    this.field.removeAttribute('aria-activedescendant');
    this.rows.forEach(({ element }, i) => {
      const isActive = i === this.active;
      element.setAttribute('aria-selected', String(isActive));
      if (!isActive) return;
      this.field.setAttribute('aria-activedescendant', element.id);
      if (scroll) element.scrollIntoView({ block: 'nearest' });
    });
  }
}

function marked(text: string, query: string, onlyStarts = false): (string | HTMLElement)[] {
  return markWords(text, query, onlyStarts).map((piece) => {
    if (!piece.isMark) return piece.text;
    const e = el('mark');
    e.textContent = piece.text;
    return e;
  });
}
