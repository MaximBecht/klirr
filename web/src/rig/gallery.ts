// The window of the presets: what comes with Klirr and what the user has saved, as cards or as a
// list, with a search and filters beside them, and the form that saves the rig below. Only what
// is in the middle scrolls, so all of that is at hand with hundreds of presets, too.

import './gallery.css';

import { byName } from '../presets';
import { el } from '../ui/knob';
import { Segmented } from '../ui/segmented';
import {
  arrange,
  countFilters,
  facetsOf,
  NO_FILTER,
  withoutLost,
  type Facet,
  type PresetEntry,
  type PresetFilter,
  type PresetPlace,
  type PresetView,
} from './gallery-filter';
import { PresetItem, type ItemActions } from './gallery-item';
import { TagField } from './tag-field';

export interface GalleryActions extends ItemActions {
  /** Draws the rig that an entry has as its `source`. */
  draw: (source: object) => Element;
  /** Keeps how the presets are shown. */
  keepView: (view: PresetView) => void;
}

/** What the window is made of: elements of the page. */
export interface GalleryParts {
  panel: HTMLElement;
  form: HTMLElement;
  /** The field for the name, in the form. */
  name: HTMLElement;
  /** What there is to know about saving. */
  info: HTMLElement;
}

const PLACES: Readonly<Record<PresetPlace, string>> = {
  own: 'Your presets',
  klirr: 'Comes with Klirr',
};
const LAYOUTS = ['cards', 'list'] as const;
/** Pictures are drawn when they are nearly in view. */
const DRAW_AHEAD = '300px';

export class PresetGallery {
  /** The tags to save the rig with. */
  readonly tagField = new TagField('Tags, if you like');
  private readonly nav = el('div', 'gallery-nav');
  private readonly search = el('input', 'window-search');
  /** Shows and hides the filters, where there is no room for them beside the presets. */
  private readonly fold = el('button', 'btn btn--ghost gallery-fold');
  private readonly filters = el('div', 'window-links gallery-filters');
  private readonly count = el('p', 'gallery-count');
  private readonly clear = el('button', 'btn btn--ghost gallery-clear');
  private readonly sort = el('select', 'device-select gallery-sort');
  /** The presets, and what is about all of them. */
  private readonly main = el('div', 'gallery-main');
  private readonly body = el('div', 'gallery-body');
  private readonly list = el('div', 'gallery-items');
  private readonly empty = el('div', 'gallery-empty');
  private readonly status = el('p', 'gallery-status');
  private readonly watcher: IntersectionObserver;
  private entries: readonly PresetEntry[] = [];
  /** By id; those that the filters leave out, too. */
  private readonly items = new Map<string, PresetItem>();
  private readonly byElement = new WeakMap<Element, PresetItem>();
  /** What is shown, from the top down. */
  private shown: PresetItem[] = [];
  private readonly links = new Map<string, HTMLButtonElement>();
  private filter = NO_FILTER;
  private current: string | null = null;
  private playing = false;
  /** The one that Tab gets to. */
  private active: PresetItem | null = null;
  /** Whether the user has changed the tags in the form. */
  private hasOwnTags = false;

  constructor(
    private readonly on: GalleryActions,
    private view: PresetView,
  ) {
    const { search, fold, filters, count, clear, sort, body, list, empty, status } = this;
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search presets');
    search.autocomplete = 'off';
    search.spellcheck = false;
    // Where typing brings up a keyboard on the screen, that waits until it is asked for.
    search.autofocus = window.matchMedia('(hover: hover)').matches;
    search.addEventListener('input', () => {
      this.setFilter({ ...this.filter, text: search.value });
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter') this.shown[0]?.element.focus();
      else if (e.key === 'Escape' && search.value !== '') {
        search.value = '';
        this.setFilter({ ...this.filter, text: '' });
      } else return;
      e.preventDefault();
    });
    fold.type = 'button';
    fold.addEventListener('click', () => {
      this.nav.classList.toggle('is-unfolded');
      this.renderFold();
    });
    filters.setAttribute('role', 'toolbar');
    filters.setAttribute('aria-orientation', 'vertical');
    filters.setAttribute('aria-label', 'Filters');
    filters.addEventListener('keydown', (e) => {
      this.onFilterKey(e);
    });
    const finder = el('div', 'gallery-finder');
    finder.append(search, fold);
    this.nav.append(finder, filters);

    count.setAttribute('role', 'status');
    clear.type = 'button';
    clear.textContent = 'CLEAR';
    clear.title = 'Shows all presets again';
    clear.addEventListener('click', () => {
      this.clearFilters();
    });
    sort.setAttribute('aria-label', 'Order');
    sort.append(new Option('By name', 'name'), new Option('Last saved', 'saved'));
    sort.value = view.sort;
    sort.addEventListener('change', () => {
      this.setView({ ...this.view, sort: sort.value === 'saved' ? 'saved' : 'name' });
    });
    const layout = new Segmented('Layout', ['Cards', 'List'], (i) => {
      this.setView({ ...this.view, layout: LAYOUTS[i] ?? 'cards' });
    });
    layout.select(LAYOUTS.indexOf(view.layout));
    const bar = el('div', 'gallery-bar');
    bar.append(count, clear, el('span', 'gallery-between'), sort, layout.element);
    list.dataset.layout = view.layout;
    list.addEventListener('keydown', (e) => {
      this.onItemKey(e);
    });
    list.addEventListener('focusin', (e) => {
      const item = this.itemAt(e.target);
      if (item) this.activate(item);
    });
    body.append(list, empty);
    this.main.append(bar, body);
    // The app's own status line says it to screen readers.
    status.setAttribute('aria-hidden', 'true');
    this.tagField.onInput = () => {
      this.hasOwnTags = true;
    };
    this.watcher = new IntersectionObserver(
      (seen) => {
        for (const { target, isIntersecting } of seen) {
          if (isIntersecting) this.byElement.get(target)?.draw(on.draw);
        }
      },
      { root: body, rootMargin: DRAW_AHEAD },
    );
  }

  /** Makes a panel of the page the window. */
  mount({ panel, form, name, info }: GalleryParts): void {
    panel.classList.remove('panel', 'panel--narrow');
    panel.classList.add('window', 'gallery');
    const head = panel.querySelector('.panel-head');
    head?.classList.replace('panel-head', 'window-head');
    head?.querySelector('h2')?.classList.add('window-title');
    head?.querySelector('.panel-close')?.classList.add('window-close');
    name.after(this.tagField.element);
    const foot = el('div', 'gallery-foot');
    foot.append(form, info, this.status);
    const middle = el('div', 'window-main');
    middle.append(this.nav, this.main);
    panel.append(middle, foot);
    panel.addEventListener('toggle', (e) => {
      if (e.newState === 'open') this.opened();
      else this.closed();
    });
  }

  show(entries: readonly PresetEntry[]): void {
    this.entries = entries;
    const ids = new Set(entries.map((p) => p.id));
    for (const [id, item] of this.items) {
      if (ids.has(id)) continue;
      this.watcher.unobserve(item.element);
      this.items.delete(id);
    }
    for (const p of entries) {
      const known = this.items.get(p.id);
      if (!known) this.add(p);
      else if (known.update(p)) {
        // It may be in view already.
        this.watcher.unobserve(known.element);
        this.watcher.observe(known.element);
      }
    }
    this.filter = withoutLost(this.filter, entries);
    this.tagField.suggest(this.knownTags());
    this.render();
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

  /** A preset has another id now. */
  renamed(from: string, to: string): void {
    const item = this.items.get(from);
    if (!item || from === to) return;
    this.items.delete(from);
    this.items.set(to, item);
    if (this.current === from) this.current = to;
  }

  /** Brings a preset into view, and takes away filters that hide it. */
  reveal(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    if (!this.shown.includes(item)) this.clearFilters();
    this.activate(item);
    item.element.scrollIntoView({ block: 'nearest' });
  }

  /** Shows the tags of the preset that saving would update, unless the user has changed them. */
  offerTags(tags: readonly string[]): void {
    if (!this.hasOwnTags) this.tagField.set(tags);
  }

  /** The next tags that are offered count, whatever is in the form. */
  forgetTags(): void {
    this.hasOwnTags = false;
  }

  /** Shows a message of the app here, too: its own line for them is behind this window. */
  tell(message: string, isError: boolean): void {
    this.status.textContent = message;
    this.status.classList.toggle('is-error', isError);
  }

  private opened(): void {
    const item = this.current === null ? undefined : this.items.get(this.current);
    if (!item || !this.shown.includes(item)) return;
    this.activate(item);
    item.element.scrollIntoView({ block: 'center' });
  }

  private closed(): void {
    this.search.value = '';
    this.nav.classList.remove('is-unfolded');
    for (const item of this.items.values()) {
      item.endEdit();
      // A model or a file that comes in meanwhile may change it.
      item.clearPicture();
    }
    this.setFilter({ ...this.filter, text: '' });
  }

  private add(p: PresetEntry): void {
    const item = new PresetItem(p, this.on, () => this.knownTags());
    this.items.set(p.id, item);
    this.byElement.set(item.element, item);
    this.watcher.observe(item.element);
  }

  /** What there is to tag with: the user's tags, and the kinds of sound. */
  private knownTags(): string[] {
    const { styles, tags } = facetsOf(this.entries, NO_FILTER);
    return [...styles, ...tags].map((t) => t.name).sort(byName);
  }

  private mark(): void {
    for (const [id, item] of this.items) {
      const isCurrent = id === this.current;
      item.setCurrent(isCurrent);
      item.setPlaying(isCurrent && this.playing);
    }
  }

  // ── What is shown ────────────────────────────────────────

  private setFilter(filter: PresetFilter): void {
    this.filter = filter;
    this.render();
    this.body.scrollTop = 0;
  }

  private clearFilters(): void {
    this.search.value = '';
    this.setFilter(NO_FILTER);
  }

  private setView(view: PresetView): void {
    this.view = view;
    this.list.dataset.layout = view.layout;
    this.on.keepView(view);
    this.render();
    this.body.scrollTop = 0;
  }

  private render(): void {
    const { entries, filter, items, active } = this;
    const at = active ? this.shown.indexOf(active) : -1;
    const hadFocus = active?.element.contains(document.activeElement) ?? false;
    const groups = arrange(entries, filter, this.view.sort);
    const before = this.shown;
    this.shown = [];
    const children: HTMLElement[] = [];
    for (const group of groups) {
      if (group.place !== null) children.push(heading(PLACES[group.place]));
      for (const { id } of group.entries) {
        const item = items.get(id);
        if (!item) continue;
        this.shown.push(item);
        children.push(item.element);
      }
    }
    const isSame =
      before.length === this.shown.length &&
      before.every((item, i) => item === this.shown[i]) &&
      this.list.childElementCount === children.length;
    if (!isSame) {
      for (const item of before) if (!this.shown.includes(item)) item.endEdit();
      const focused = document.activeElement as HTMLElement | null;
      this.list.replaceChildren(...children);
      if (hadFocus && focused?.isConnected) focused.focus({ preventScroll: true });
    }
    // Where one was, the next one is.
    if (!active || !this.shown.includes(active)) {
      const next = this.shown[Math.min(Math.max(at, 0), this.shown.length - 1)] ?? null;
      this.activate(next);
      if (hadFocus) (next?.element ?? this.search).focus();
    }
    this.renderFilters();
    this.renderEmpty();
  }

  private renderEmpty(): void {
    const { entries, filter, shown, empty } = this;
    const isFiltered = countFilters(filter) > 0 || filter.text.trim() !== '';
    this.count.textContent = isFiltered
      ? `${shown.length} of ${entries.length}`
      : `${entries.length} presets`;
    this.clear.hidden = !isFiltered;
    empty.hidden = shown.length > 0;
    if (shown.length > 0) return;
    const text = el('p');
    if (filter.place === 'own' && !entries.some((p) => p.place === 'own')) {
      text.textContent =
        'No presets of your own yet. Change anything on the canvas, then name it below: it appears here.';
    } else if (filter.favourites && !entries.some((p) => p.isFavourite)) {
      text.textContent = 'No favourites yet. The star on a preset puts it here.';
    } else {
      text.textContent = 'No preset fits the search and the filters.';
    }
    const all = el('button', 'btn btn--ghost');
    all.type = 'button';
    all.textContent = 'SHOW ALL PRESETS';
    all.addEventListener('click', () => {
      this.clearFilters();
      this.search.focus();
    });
    empty.replaceChildren(text, all);
  }

  // ── The filters ──────────────────────────────────────────

  private renderFilters(): void {
    const { entries, filter } = this;
    const { all, favourites, places, styles, tags } = facetsOf(entries, filter);
    const toggled = (list: readonly string[], key: string) =>
      list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
    const place = (key: PresetPlace) =>
      this.link(`place:${key}`, PLACES[key], places[key], filter.place === key, () => ({
        place: this.filter.place === key ? null : key,
      }));
    const style = ({ key, name, count }: Facet) =>
      this.link(`style:${key}`, name, count, filter.style === key, () => ({
        style: this.filter.style === key ? null : key,
      }));
    const tag = ({ key, name, count }: Facet) =>
      this.link(`tag:${key}`, name, count, filter.tags.includes(key), () => ({
        tags: toggled(this.filter.tags, key),
      }));
    const children = [
      this.link('all', 'All presets', all, countFilters(filter) === 0, () => ({
        ...NO_FILTER,
        text: this.filter.text,
      })),
      this.link('favourites', 'Favourites', favourites, filter.favourites, () => ({
        favourites: !this.filter.favourites,
      })),
      place('own'),
      place('klirr'),
      groupName('Sound'),
      ...styles.map(style),
      ...(tags.length > 0 ? [groupName('Your tags'), ...tags.map(tag)] : []),
    ];
    const old = [...this.filters.children];
    if (
      old.length !== children.length ||
      children.some((c, i) => c !== old[i] && !isName(c, old[i]))
    ) {
      const { activeElement } = document;
      const { scrollTop } = this.filters;
      this.filters.replaceChildren(...children);
      this.filters.scrollTop = scrollTop;
      if (activeElement instanceof HTMLElement && this.filters.contains(activeElement)) {
        activeElement.focus({ preventScroll: true });
      }
    }
    const links = this.filterLinks();
    if (!links.some((l) => l.tabIndex === 0) && links[0]) links[0].tabIndex = 0;
    this.renderFold();
  }

  /** A filter in the list: the same button each time. */
  private link(
    key: string,
    name: string,
    count: number,
    isOn: boolean,
    change: () => Partial<PresetFilter>,
  ): HTMLButtonElement {
    let b = this.links.get(key);
    if (!b) {
      b = el('button', 'window-link gallery-filter');
      b.type = 'button';
      b.tabIndex = -1;
      b.append(el('span', 'gallery-filter-name'), el('span', 'gallery-filter-count'));
      b.addEventListener('click', () => {
        this.setFilter({ ...this.filter, ...change() });
      });
      this.links.set(key, b);
    }
    const [label, number] = b.children;
    if (label) label.textContent = name;
    if (number) number.textContent = String(count);
    b.title = name;
    b.setAttribute('aria-pressed', String(isOn));
    b.classList.toggle('is-none', count === 0 && !isOn);
    return b;
  }

  private filterLinks(): HTMLButtonElement[] {
    return [...this.filters.querySelectorAll<HTMLButtonElement>('.gallery-filter')];
  }

  /** The arrows go through the filters: for Tab they are one stop. */
  private onFilterKey(e: KeyboardEvent): void {
    const links = this.filterLinks();
    const at = links.findIndex((l) => l === document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[e.key];
    const next = to === undefined ? undefined : links[to];
    if (to === undefined || at < 0) return;
    e.preventDefault();
    if (!next) return;
    for (const l of links) l.tabIndex = l === next ? 0 : -1;
    next.focus();
  }

  private renderFold(): void {
    const { fold, nav, filter, shown } = this;
    const isUnfolded = nav.classList.contains('is-unfolded');
    const n = countFilters(filter);
    fold.textContent = isUnfolded ? `SHOW ${shown.length}` : n > 0 ? `FILTERS · ${n}` : 'FILTERS';
    fold.setAttribute('aria-expanded', String(isUnfolded));
    fold.classList.toggle('is-on', n > 0 || isUnfolded);
    this.main.classList.toggle('is-covered', isUnfolded);
  }

  // ── The keyboard ─────────────────────────────────────────

  private itemAt(target: EventTarget | null): PresetItem | null {
    const card = target instanceof Element ? target.closest('.gallery-card') : null;
    return (card && this.byElement.get(card)) ?? null;
  }

  private activate(item: PresetItem | null): void {
    if (item === this.active) return;
    this.active?.setReachable(false);
    this.active = item;
    item?.setReachable(true);
  }

  private onItemKey(e: KeyboardEvent): void {
    const item = this.itemAt(e.target);
    if (!item || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof Element && e.target.closest('.gallery-form')) return;
    const isOnCard = e.target === item.element;
    if (e.key === 'F2') item.edit();
    else if (e.key === 'Enter' && isOnCard) item.open();
    else if (e.key === ' ' && isOnCard) item.toggle();
    else {
      const next = this.nextTo(item, e.key);
      if (next === undefined) return;
      if (next) {
        next.element.focus({ preventScroll: true });
        next.element.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') this.search.focus();
    }
    e.preventDefault();
  }

  /** Where a key leads to: null if there is nothing, undefined if it does not lead anywhere. */
  private nextTo(item: PresetItem, key: string): PresetItem | null | undefined {
    const { shown } = this;
    const at = shown.indexOf(item);
    switch (key) {
      case 'Home':
        return shown[0];
      case 'End':
        return shown.at(-1);
      case 'ArrowLeft':
        return shown[at - 1] ?? null;
      case 'ArrowRight':
        return shown[at + 1] ?? null;
      case 'ArrowDown':
        return this.inNextRow(item, shown.slice(at + 1));
      case 'ArrowUp':
        return this.inNextRow(item, shown.slice(0, at).reverse());
      default:
        return undefined;
    }
  }

  /** The one below or above it: in the first other row of `rest`, the one that is nearest. */
  private inNextRow(item: PresetItem, rest: readonly PresetItem[]): PresetItem | null {
    const { offsetTop, offsetLeft } = item.element;
    const first = rest.find((o) => o.element.offsetTop !== offsetTop);
    if (!first) return null;
    let best = first;
    const away = (o: PresetItem) => Math.abs(o.element.offsetLeft - offsetLeft);
    for (const o of rest.slice(rest.indexOf(first))) {
      if (o.element.offsetTop !== first.element.offsetTop) break;
      if (away(o) < away(best)) best = o;
    }
    return best;
  }
}

function heading(text: string): HTMLElement {
  const e = el('h3', 'settings-heading gallery-heading');
  e.textContent = text;
  return e;
}

function groupName(text: string): HTMLElement {
  const e = el('p', 'window-group');
  e.textContent = text;
  return e;
}

/** Whether both are the same name of a group. */
const isName = (a: Element, b: Element | undefined) =>
  a.matches('.window-group') && b?.matches('.window-group') && a.textContent === b.textContent;
