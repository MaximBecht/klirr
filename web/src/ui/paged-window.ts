// A window with pages, over the dimmed app: a search and the list of pages on the left, the page
// on the right. It is for what is opened, done, and left again. What is needed next to the rig is
// a panel beside the canvas instead (`rig/dock.ts`).
//
// The pages are written in the page's HTML. A new one is one more `section` there, with its
// `data-page`, `data-title`, `data-group` and `data-page-icon`: the list follows from that. The
// search finds every `.setting` on them by its name and its hints. Other words that someone may
// look for are in its `data-keywords`. One with `data-unlisted` is not found. A text of the help is
// a `.setting`, too, with `.setting--topic`.
//
// What opens it has the window's id as its `popovertarget`, and the page to open in
// `data-opens-page`, if it is for one.

import './paged-window.css';

import type { SearchEntry } from './find-settings';
import { icon, isIcon, setIcon, type IconName } from './icons';
import { el } from './knob';
import { WindowSearch } from './window-search';

/** No room for the list and a page side by side: one of the two is shown. As in the stylesheet. */
const NARROW = '(max-width: 720px)';
/** How long a setting that was searched for is highlighted, in ms. As in the stylesheet. */
const HIGHLIGHT_MS = 2600;

interface Page {
  id: string;
  title: string;
  group: string;
  icon: IconName;
  element: HTMLElement;
  link: HTMLButtonElement;
}

export class PagedWindow {
  /** Called when another page comes into view, and with null when none is any more. */
  onPage: (page: string | null) => void = () => undefined;

  private readonly pages: readonly Page[];
  private readonly search: WindowSearch;
  private readonly list = el('div', 'window-links');
  private readonly body = el('div', 'window-pages');
  private readonly status = el('p', 'window-status');
  private readonly narrow = window.matchMedia(NARROW);
  private current: Page;
  /** Whether the list is shown, where there is room for only one of the two. */
  private listing = true;
  private shown: string | null = null;
  /** The field that it is opened for. */
  private field: HTMLElement | null = null;
  /** What is highlighted, until this timer ends. */
  private highlighted: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly element: HTMLElement) {
    const { id } = element;
    const name = element.dataset.title ?? '';
    this.pages = [...element.querySelectorAll<HTMLElement>('[data-page]')].map((e) => this.page(e));
    const [first] = this.pages;
    if (!first) throw new Error(`#${id} has no pages`);
    this.current = first;

    const title = el('h2', 'window-title');
    title.id = `${id}-title`;
    title.textContent = name;
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-labelledby', title.id);
    const back = barButton('back', `All of ${name.toLowerCase()}`, () => {
      this.listing = true;
      this.render();
      this.current.link.focus();
    });
    back.classList.add('window-back');
    const close = barButton('close', 'Close', () => {
      this.close();
    });
    close.classList.add('window-close');
    const head = el('header', 'window-head');
    head.append(back, title, close);

    this.search = new WindowSearch({
      name,
      nothing: element.dataset.nothing ?? '',
      index: () => this.pages.map((p) => ({ ...p, entries: settingsOf(p.element).map(describe) })),
      choose: (at, entry) => {
        const page = this.pages[at];
        if (page) this.goTo(page, entry === null ? null : settingsOf(page.element)[entry]);
      },
    });
    const nav = el('nav', 'window-nav');
    nav.setAttribute('aria-label', name);
    nav.append(this.search.element, this.list);
    for (const group of new Set(this.pages.map((p) => p.group))) {
      const e = el('p', 'window-group');
      e.textContent = group;
      this.list.append(e, ...this.pages.filter((p) => p.group === group).map((p) => p.link));
    }
    this.body.append(...this.pages.map((p) => p.element));
    // The app's own status line says it to screen readers.
    this.status.setAttribute('aria-hidden', 'true');
    const main = el('div', 'window-main');
    main.append(nav, this.body);
    element.replaceChildren(head, main, this.status);

    // These come before the window opens: that is what a click does last.
    for (const opener of this.openers()) {
      opener.addEventListener('click', () => {
        this.choose(opener.dataset.opensPage);
      });
    }
    element.addEventListener('toggle', () => {
      if (this.isOpen) this.takeFocus();
      else this.search.clear();
      this.render();
    });
    this.narrow.addEventListener('change', () => {
      this.render();
    });
    this.render();
  }

  /** The page in view; null if there is none. */
  get inView(): string | null {
    if (!this.isOpen || (this.narrow.matches && this.listing)) return null;
    return this.current.id;
  }

  /** Opens it: at a page and a field of it, or where it was left. */
  open(page?: string, field?: HTMLElement): void {
    this.choose(page);
    this.field = field ?? null;
    if (this.isOpen) this.takeFocus();
    else this.element.showPopover();
  }

  close(): void {
    this.element.hidePopover();
  }

  /** Shows a message of the app here, too: its own line for them is behind this window. */
  tell(message: string, isError: boolean): void {
    this.status.textContent = message;
    this.status.classList.toggle('is-error', isError);
  }

  private get isOpen(): boolean {
    return this.element.matches(':popover-open');
  }

  private openers(): NodeListOf<HTMLElement> {
    return document.querySelectorAll(`[popovertarget="${this.element.id}"]`);
  }

  private page(element: HTMLElement): Page {
    const { page: id = '', title = '', group = '', pageIcon = '' } = element.dataset;
    if (!isIcon(pageIcon)) throw new Error(`the page ${id} has no icon`);
    const heading = el('h3', 'window-page-title');
    heading.textContent = title;
    heading.id = `${this.element.id}-${id}`;
    heading.tabIndex = -1;
    element.prepend(heading);
    element.setAttribute('aria-labelledby', heading.id);
    const link = el('button', 'window-link');
    link.type = 'button';
    link.append(icon(pageIcon), title);
    link.addEventListener('click', () => {
      this.go(id);
    });
    return { id, title, group, icon: pageIcon, element, link };
  }

  /** Goes to a page, with the keyboard, too, where the list makes way for it. */
  private go(id: string): void {
    this.choose(id);
    this.render();
    if (this.narrow.matches) this.takeFocus();
  }

  /** Without a page, the list is what is wanted, where it has a place of its own. */
  private choose(id: string | undefined): void {
    const page = this.pages.find((p) => p.id === id);
    this.listing = page === undefined;
    if (!page) return;
    if (page !== this.current) this.body.scrollTop = 0;
    this.current = page;
  }

  private takeFocus(): void {
    const { link, element } = this.current;
    const heading = element.querySelector<HTMLElement>('.window-page-title');
    this.render();
    const { field } = this;
    this.field = null;
    if (field) field.focus();
    else if (this.narrow.matches && !this.listing) heading?.focus({ preventScroll: true });
    else link.focus({ preventScroll: true });
  }

  /** Goes to a page, and to a setting there, if that is what was searched for. */
  private goTo(page: Page, setting: HTMLElement | null | undefined): void {
    this.go(page.id);
    if (!setting) {
      this.takeFocus();
      return;
    }
    // One that is not there at the moment has another in its place on the same card.
    const target = setting.hidden ? (setting.parentElement ?? setting) : setting;
    target.scrollIntoView({ block: 'center' });
    // The keyboard goes on from here: the next Tab is at its control.
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    this.highlight(target);
  }

  private highlight(target: HTMLElement | null): void {
    clearTimeout(this.timer);
    this.highlighted?.classList.remove('is-found');
    this.highlighted = target;
    if (!target) return;
    // Anew, if it is the same one again.
    target.getBoundingClientRect();
    target.classList.add('is-found');
    this.timer = setTimeout(() => {
      this.highlight(null);
    }, HIGHLIGHT_MS);
  }

  private render(): void {
    this.element.classList.toggle('is-listing', this.listing);
    for (const p of this.pages) {
      p.element.hidden = p !== this.current;
      if (p === this.current) p.link.setAttribute('aria-current', 'page');
      else p.link.removeAttribute('aria-current');
    }
    const { inView } = this;
    if (inView === this.shown) return;
    this.shown = inView;
    this.onPage(inView);
  }
}

/** The settings on a page that the search finds, also those that are not there at the moment. */
function settingsOf(page: HTMLElement): HTMLElement[] {
  return [...page.querySelectorAll<HTMLElement>('.setting:not([data-unlisted])')];
}

/** What the search knows of a setting. */
function describe(setting: HTMLElement): SearchEntry {
  const name = setting.querySelector('.setting-name');
  const hints = [...setting.querySelectorAll('.setting-hint')];
  const title = [...(name?.childNodes ?? [])].filter((n) => !hints.some((h) => h === n));
  const choices = [...setting.querySelectorAll('option')].map((o) => o.text);
  return {
    title: plain(title.map((n) => n.textContent).join(' ')),
    hint: plain(hints.map((h) => h.textContent).join(' ')),
    keywords: plain([setting.dataset.keywords, ...choices].join(' ')),
  };
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

function barButton(name: 'back' | 'close', label: string, run: () => void): HTMLButtonElement {
  const b = el('button', 'panel-close');
  b.type = 'button';
  setIcon(b, name, label);
  b.addEventListener('click', run);
  return b;
}
