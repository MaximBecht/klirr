// What is above the list of the library: the search, the kinds, and the menus that say where
// something is, in which folder, and which tags it has.

import { kindIcon, setIcon, type IconName } from '../ui/icons';
import { el } from '../ui/knob';
import {
  foldersOf,
  KIND_NAMES,
  NO_FILTER,
  PLACE_NAMES,
  type Asset,
  type AssetFilter,
  type AssetKind,
  type Place,
} from './library';
import { tagChip } from './tag-editor';
import { countTags, hasTag, NO_TAG } from './tags';

export const ICONS: Readonly<Record<AssetKind, IconName>> = {
  nam: 'nam',
  ir: 'cab',
  sample: 'sample',
  preset: 'presets',
  lane: 'lane',
};

/** The value of the entry for assets without tags. No tag is like it, as they are trimmed. */
const WITHOUT = ' ';

export class AssetFilters {
  readonly element = el('div', 'assets-head');
  readonly search = el('input', 'assets-search');
  private readonly tabs = el('div', 'assets-tabs');
  private readonly menus = el('div', 'assets-menus');
  private readonly places = menu('Where it is');
  private readonly folders = menu('Folder');
  private readonly tags = menu('Tag');
  private readonly chips = el('div', 'assets-tag-filter');
  /** Shows the menus where a low panel hides them. */
  private readonly toggle = el('button', 'btn btn--ghost btn--icon assets-filter');
  private filter = NO_FILTER;

  /** `onChange` is called when the user has changed it. */
  constructor(private readonly onChange: () => void) {
    const { element, search, tabs, menus, places, folders, tags, chips, toggle } = this;
    search.type = 'search';
    search.placeholder = 'Search the library';
    search.setAttribute('aria-label', 'Search the library');
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.addEventListener('input', () => {
      this.change({ text: search.value });
    });

    toggle.type = 'button';
    setIcon(toggle, 'filter', 'Filters');
    toggle.title = 'Where it is, folders and tags';
    toggle.addEventListener('click', () => {
      this.open(!element.classList.contains('is-filtering'));
    });
    this.open(false);

    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Kind');
    for (const kind of [null, ...(Object.keys(KIND_NAMES) as AssetKind[])]) {
      const b = el('button', 'assets-tab');
      b.type = 'button';
      b.dataset.kind = kind ?? '';
      if (kind !== null) b.append(kindIcon(ICONS[kind]));
      // Short, for two rows of them in a narrow panel.
      b.append(kind === null ? 'All' : kind === 'nam' ? 'NAM' : KIND_NAMES[kind], el('span'));
      if (kind !== null) b.title = KIND_NAMES[kind];
      b.addEventListener('click', () => {
        this.change({ kind });
      });
      tabs.append(b);
    }

    places.append(new Option('Everywhere', ''));
    for (const [place, name] of Object.entries(PLACE_NAMES)) places.append(new Option(name, place));
    places.addEventListener('change', () => {
      this.change({ place: (places.value || null) as Place | null });
    });
    folders.addEventListener('change', () => {
      this.change({ folder: folders.value || null });
    });
    tags.addEventListener('change', () => {
      const { value } = tags;
      if (value !== '') this.addTag(value === WITHOUT ? NO_TAG : value);
    });
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Only with these tags');
    menus.append(places, folders, tags);
    element.append(search, toggle, tabs, menus, chips);
  }

  get value(): AssetFilter {
    return this.filter;
  }

  /** Lets everything through again. */
  clear(): void {
    this.filter = NO_FILTER;
    this.search.value = '';
  }

  /** Shows only what has this tag, too. */
  addTag(tag: string): void {
    const { tags } = this.filter;
    // What has no tags has none of the others either.
    const others = tag === NO_TAG ? [] : tags.filter((t) => t !== NO_TAG);
    if (!hasTag({ tags: others }, tag)) this.change({ tags: [...others, tag] });
  }

  /** `all` there is, what is found of `any` kind, and what of that is of the chosen one. */
  show(all: readonly Asset[], any: readonly Asset[], found: readonly Asset[]): void {
    const { filter } = this;
    for (const b of this.tabs.querySelectorAll<HTMLElement>('.assets-tab')) {
      const { kind } = b.dataset;
      const n = kind ? any.filter((a) => a.kind === kind).length : any.length;
      b.setAttribute('aria-pressed', String((filter.kind ?? '') === kind));
      const count = b.querySelector('span');
      if (count) count.textContent = ` ${n}`;
    }
    this.places.value = filter.place ?? '';
    this.showFolders(all);
    this.showTags(all, found);
    const isFiltered = filter.place !== null || filter.folder !== null || filter.tags.length > 0;
    this.element.classList.toggle('is-filtered', isFiltered);
  }

  private open(isOpen: boolean): void {
    this.element.classList.toggle('is-filtering', isOpen);
    this.toggle.setAttribute('aria-expanded', String(isOpen));
  }

  private change(part: Partial<AssetFilter>): void {
    this.filter = { ...this.filter, ...part };
    this.onChange();
  }

  private showFolders(all: readonly Asset[]): void {
    const { folders, filter } = this;
    const paths = foldersOf(all);
    // The folder may be gone by now: it is still what is looked for.
    if (filter.folder !== null && !paths.includes(filter.folder)) paths.push(filter.folder);
    folders.hidden = paths.length === 0;
    fill(folders, [
      ['', 'All folders'],
      ...paths.map((path): [string, string] => {
        const names = path.split('/');
        return [path, `${'\u2003'.repeat(names.length - 1)}${names.at(-1) ?? ''}`];
      }),
    ]);
    folders.value = filter.folder ?? '';
    folders.title = filter.folder ?? '';
  }

  /** Offers the tags that what is found has: with any of them, something is left. */
  private showTags(all: readonly Asset[], found: readonly Asset[]): void {
    const { tags, chips, filter } = this;
    tags.hidden = !all.some((a) => a.tags.length > 0);
    const without = found.filter((a) => a.tags.length === 0).length;
    fill(tags, [
      ['', filter.tags.length > 0 ? 'Another tag' : 'Any tag'],
      ...countTags(found)
        .filter(({ tag }) => !hasTag(filter, tag))
        .map(({ tag, count }): [string, string] => [tag, `${tag} (${count})`]),
      ...(without > 0 && filter.tags.length === 0
        ? [[WITHOUT, `Without tags (${without})`] as const]
        : []),
    ]);
    tags.value = '';
    chips.hidden = filter.tags.length === 0;
    chips.replaceChildren(
      ...filter.tags.map((tag) =>
        tagChip(tag === NO_TAG ? 'Without tags' : tag, {
          remove: {
            label: tag === NO_TAG ? 'Show those with tags, too' : `Do not ask for ${tag}`,
            run: () => {
              this.change({ tags: filter.tags.filter((t) => t !== tag) });
              tags.focus();
            },
          },
        }),
      ),
    );
  }
}

function menu(label: string): HTMLSelectElement {
  const e = el('select', 'device-select');
  e.setAttribute('aria-label', label);
  return e;
}

/** Fills a menu, unless it has just that: it may be open. */
function fill(e: HTMLSelectElement, options: readonly (readonly [string, string])[]): void {
  const now = [...e.options];
  const isSame =
    now.length === options.length &&
    options.every(([value, text], i) => now[i]?.value === value && now[i].text === text);
  if (!isSame) e.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
}
