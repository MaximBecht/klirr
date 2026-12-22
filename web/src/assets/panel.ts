// The library, a panel beside the rig: everything there is to build rigs from, with a search, and what to
// do with it. Entries are dragged onto the canvas, or used where they fit best.

import './panel.css';

import { isElement } from '../ui/dom';
import { kindIcon, setIcon, setLabel, type IconName } from '../ui/icons';
import { el } from '../ui/knob';
import {
  findAssets,
  KIND_NAMES,
  PLACE_NAMES,
  type Asset,
  type AssetFilter,
  type AssetKind,
  type Place,
} from './library';

/** What an entry of the library is, while it is dragged: its kind and id, as in `assetKey`. */
export const ASSET_TYPE = 'application/x-klirr-asset';

export const assetKey = ({ kind, id }: Pick<Asset, 'kind' | 'id'>) => `${kind}:${id}`;

export interface AssetActions {
  use: (asset: Asset) => void;
  /** Asks for files to add, or for the one that is missing. */
  addFiles: (missing?: Asset) => void;
  /** Whether it can be deleted here. */
  canRemove: (asset: Asset) => boolean;
  remove: (asset: Asset) => void;
  /** Whether it is a file in a folder that can be shown. */
  canReveal: (asset: Asset) => boolean;
  reveal: (asset: Asset) => void;
  /** The folder the files are in, if they are in one. */
  folder?: { path: () => string; open: () => void; choose: () => void } | undefined;
}

/** More rows than this are not drawn: a folder may hold thousands of models. */
const MAX_ROWS = 300;
const ARM_MS = 3000;

const USE: Readonly<Record<AssetKind, string>> = {
  nam: 'USE',
  ir: 'USE',
  sample: 'USE',
  preset: 'OPEN',
  lane: 'ADD',
};

/** What one of a kind is called, among others; a rig, an amp preset or a lane says so itself. */
const KIND: Readonly<Record<AssetKind, string>> = {
  nam: 'NAM',
  ir: 'Cabinet',
  sample: 'Sample',
  preset: '',
  lane: '',
};

const ICONS: Readonly<Record<AssetKind, IconName>> = {
  nam: 'nam',
  ir: 'cab',
  sample: 'sample',
  preset: 'presets',
  lane: 'lane',
};

/** What "use" does, for those who wonder. */
const USE_NOTES: Readonly<Record<AssetKind, string>> = {
  nam: 'Plays it in the selected amp or pedal, or in a new one',
  ir: 'Plays it in the selected cabinet, or in the first',
  sample: 'Plays it in the selected sample player, or in the first',
  preset: 'Opens it in place of this rig',
  lane: 'Adds it to the rig',
};

export class AssetPanel {
  readonly element = el('div', 'assets');
  private readonly search = el('input', 'assets-search');
  private readonly tabs = el('div', 'assets-tabs');
  private readonly placeMenu = el('select', 'device-select rig-select');
  private readonly list = el('div', 'assets-list');
  private readonly empty = el('div', 'assets-empty');
  private readonly details = el('div', 'assets-details');
  private readonly count = el('span', 'assets-count');
  private assets: readonly Asset[] = [];
  private shown: readonly Asset[] = [];
  private filter: AssetFilter = { text: '', kind: null, place: null };
  /** The chosen entry (see `assetKey`). */
  private chosen: string | null = null;

  constructor(private readonly on: AssetActions) {
    const { element, search, tabs, placeMenu, list, empty, details, count } = this;
    search.type = 'search';
    search.placeholder = 'Search the library';
    search.setAttribute('aria-label', 'Search the library');
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.addEventListener('input', () => {
      this.filter = { ...this.filter, text: search.value };
      this.render();
    });
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      list.focus();
      if (this.chosenAt() < 0) this.choose(0);
    });
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Kind');
    placeMenu.setAttribute('aria-label', 'Where it is');
    placeMenu.append(new Option('Everywhere', ''));
    for (const [place, name] of Object.entries(PLACE_NAMES)) {
      placeMenu.append(new Option(name, place));
    }
    placeMenu.addEventListener('change', () => {
      this.filter = { ...this.filter, place: (placeMenu.value || null) as Place | null };
      this.render();
    });

    list.tabIndex = 0;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Assets');
    list.addEventListener('keydown', (e) => {
      this.onKey(e);
    });
    list.addEventListener('click', (e) => {
      const row = rowOf(e.target);
      // What is clicked is in view, and must stay where it is for a second click.
      if (row) this.choose(Number(row.dataset.at), false);
    });
    list.addEventListener('dblclick', (e) => {
      if (rowOf(e.target)) this.useChosen();
    });
    list.addEventListener('dragstart', (e) => {
      const row = rowOf(e.target);
      const asset = row && this.shown[Number(row.dataset.at)];
      if (!asset || !e.dataTransfer) return;
      this.choose(Number(row.dataset.at));
      e.dataTransfer.setData(ASSET_TYPE, assetKey(asset));
      e.dataTransfer.effectAllowed = 'copy';
    });
    empty.setAttribute('role', 'status');
    details.setAttribute('role', 'group');
    details.setAttribute('aria-label', 'Chosen asset');

    const add = textButton('ADD FILES…', () => {
      on.addFiles();
    });
    setLabel(add, 'add', 'ADD FILES…');
    add.title =
      'NAM models (.nam), impulse responses and samples; they stay on your computer. With Cabinets or Samples chosen above, sound files are added as those.';
    const foot = el('div', 'assets-foot');
    foot.append(add);
    const { folder } = on;
    if (folder) {
      const open = textButton('OPEN FOLDER', folder.open);
      setLabel(open, 'folder', 'OPEN FOLDER');
      open.addEventListener('pointerenter', () => {
        open.title = folder.path();
      });
      const other = textButton('CHANGE…', folder.choose);
      other.title = 'Choose another folder for the library';
      foot.append(open, other);
    }
    foot.append(count);
    const head = el('div', 'assets-head');
    head.append(search, tabs, placeMenu);
    element.append(head, list, empty, details, foot);
  }

  /** The kind of asset that is shown; null for all. */
  get kind(): AssetKind | null {
    return this.filter.kind;
  }

  focus(): void {
    this.search.focus();
  }

  /** Shows these assets, as far as the search lets them through. */
  show(assets: readonly Asset[]): void {
    this.assets = assets;
    this.render();
  }

  /** Chooses an asset, in view: one that was just added. */
  reveal(asset: Pick<Asset, 'kind' | 'id'>): void {
    this.chosen = assetKey(asset);
    if (!findAssets(this.assets, this.filter).some((a) => assetKey(a) === this.chosen)) {
      this.filter = { text: '', kind: null, place: null };
      this.search.value = '';
      this.placeMenu.value = '';
    }
    this.render();
    this.scrollToChosen();
  }

  private render(): void {
    const { filter, list } = this;
    const inPlace = findAssets(this.assets, { ...filter, kind: null });
    this.renderTabs(inPlace);
    const found = findAssets(this.assets, filter);
    this.shown = found.slice(0, MAX_ROWS);
    list.replaceChildren(...this.shown.map((a, i) => row(a, i, filter.kind === null)));
    list.hidden = found.length === 0;
    const more = found.length - this.shown.length;
    this.empty.hidden = found.length > 0 && more === 0;
    this.empty.textContent = more > 0 ? `${more} more: search to find them` : this.emptyText();
    this.count.textContent = `${found.length} of ${this.assets.length}`;
    this.renderChosen();
  }

  private emptyText(): string {
    const { text, kind, place } = this.filter;
    if (text.trim() !== '') return 'Nothing found';
    if (place === 'missing') return 'Nothing is missing: every rig has its files';
    if (kind === 'preset') return 'No presets yet: save this rig as one, above';
    if (kind === 'lane') return 'No lanes yet: group nodes into one, and save it';
    return 'Nothing here yet: add files, or drop them here';
  }

  private renderTabs(assets: readonly Asset[]): void {
    const { tabs, filter } = this;
    if (tabs.childElementCount === 0) {
      for (const kind of [null, ...(Object.keys(KIND_NAMES) as AssetKind[])]) {
        const b = el('button', 'assets-tab');
        b.type = 'button';
        b.dataset.kind = kind ?? '';
        if (kind !== null) b.append(kindIcon(ICONS[kind]));
        b.append(kind === null ? 'All' : KIND_NAMES[kind], el('span'));
        b.addEventListener('click', () => {
          this.filter = { ...this.filter, kind };
          this.render();
        });
        tabs.append(b);
      }
    }
    for (const b of tabs.querySelectorAll<HTMLElement>('.assets-tab')) {
      const { kind } = b.dataset;
      const n = kind ? assets.filter((a) => a.kind === kind).length : assets.length;
      b.setAttribute('aria-pressed', String((filter.kind ?? '') === kind));
      const count = b.querySelector('span');
      if (count) count.textContent = ` ${n}`;
    }
  }

  private chosenAt(): number {
    return this.shown.findIndex((a) => assetKey(a) === this.chosen);
  }

  private choose(at: number, scroll = true): void {
    const asset = this.shown[Math.max(0, Math.min(this.shown.length - 1, at))];
    if (!asset) return;
    this.chosen = assetKey(asset);
    this.renderChosen();
    if (scroll) this.scrollToChosen();
  }

  private scrollToChosen(): void {
    this.list.children[this.chosenAt()]?.scrollIntoView({ block: 'nearest' });
  }

  private useChosen(): void {
    const asset = this.shown[this.chosenAt()];
    if (asset && asset.place !== 'missing') this.on.use(asset);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = this.chosenAt();
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + 10,
      PageUp: at - 10,
      Home: 0,
      End: this.shown.length - 1,
    }[e.key];
    if (to !== undefined) this.choose(to);
    else if (e.key === 'Enter') this.useChosen();
    else return;
    e.preventDefault();
  }

  /** Marks the chosen entry, and says more about it. */
  private renderChosen(): void {
    const at = this.chosenAt();
    [...this.list.children].forEach((r, i) => {
      r.setAttribute('aria-selected', String(i === at));
    });
    const asset = this.shown[at];
    if (asset) this.list.setAttribute('aria-activedescendant', rowId(at));
    else this.list.removeAttribute('aria-activedescendant');
    // It has its place before there is something in it: a list that got lower with the first click
    // would move away under the second.
    this.details.hidden = this.shown.length === 0;
    this.details.replaceChildren(...(asset ? this.describe(asset) : [nothingChosen()]));
  }

  private describe(asset: Asset): HTMLElement[] {
    const { on } = this;
    const name = el('strong', 'assets-name');
    name.textContent = asset.name;
    const facts = el('dl', 'assets-facts');
    const about = asset.place === 'here' ? asset.about : '';
    for (const [what, value] of [
      ['Where', PLACE_NAMES[asset.place]],
      ['About', about],
      ...asset.facts,
      ['Used in', asset.usedIn.join(', ')],
    ] as const) {
      if (value === '') continue;
      const dt = el('dt');
      dt.textContent = what;
      const dd = el('dd');
      dd.textContent = value;
      facts.append(dt, dd);
    }
    // A low panel has no room for the facts.
    const told = [...facts.children].map((e) => e.textContent);
    name.title = [
      asset.name,
      ...told.flatMap((t, i) => (i % 2 ? [`${told[i - 1] ?? ''}: ${t}`] : [])),
    ].join('\n');
    const buttons = el('div', 'assets-buttons');
    if (asset.place === 'missing') {
      const add = textButton('ADD ITS FILE…', () => {
        on.addFiles(asset);
      });
      add.title = 'It is found by what is in it: the file may have another name by now';
      buttons.append(add);
    } else {
      const use = textButton(USE[asset.kind], () => {
        on.use(asset);
      });
      use.title = USE_NOTES[asset.kind];
      use.classList.add('assets-use');
      buttons.append(use);
    }
    if (on.canReveal(asset)) {
      buttons.append(
        textButton('SHOW IN FOLDER', () => {
          on.reveal(asset);
        }),
      );
    }
    if (on.canRemove(asset)) buttons.append(this.deleteButton(asset));
    return [name, facts, buttons];
  }

  /** Deletes at the second click. */
  private deleteButton(asset: Asset): HTMLButtonElement {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (armed: boolean) => {
      clearTimeout(timer);
      b.classList.toggle('is-armed', armed);
      if (!armed) {
        setIcon(b, 'trash', 'DELETE');
      } else {
        b.removeAttribute('aria-label');
        b.textContent = 'SURE?';
        timer = setTimeout(() => {
          arm(false);
        }, ARM_MS);
      }
    };
    const b = textButton('', () => {
      if (!b.classList.contains('is-armed')) {
        arm(true);
        return;
      }
      clearTimeout(timer);
      this.list.focus();
      this.on.remove(asset);
    });
    setIcon(b, 'trash', 'DELETE');
    b.title = `Delete ${asset.name}`;
    b.classList.add('btn--icon', 'assets-delete');
    return b;
  }
}

function nothingChosen(): HTMLElement {
  const e = el('p', 'assets-none');
  e.textContent = 'Choose something to see more about it. Double-click to use it.';
  return e;
}

const rowId = (at: number) => `asset-${at}`;

function rowOf(target: EventTarget | null): HTMLElement | null {
  return isElement(target) ? target.closest<HTMLElement>('.assets-row') : null;
}

/** An entry of the list; `withKind` says what it is, too. */
function row(asset: Asset, at: number, withKind: boolean): HTMLElement {
  const e = el('div', 'assets-row');
  e.id = rowId(at);
  e.dataset.at = String(at);
  e.dataset.place = asset.place;
  e.setAttribute('role', 'option');
  e.setAttribute('aria-selected', 'false');
  e.draggable = asset.place !== 'missing';
  const name = el('span', 'assets-row-name');
  name.textContent = asset.name;
  const about = el('span', 'assets-row-about');
  about.textContent = [withKind ? KIND[asset.kind] : '', asset.about].filter(Boolean).join(' · ');
  const mark = el('span', 'assets-mark');
  mark.title = PLACE_NAMES[asset.place];
  e.title = `${asset.name}\n${about.textContent}`;
  e.append(kindIcon(ICONS[asset.kind]), name, mark, about);
  return e;
}

function textButton(label: string, run: () => void): HTMLButtonElement {
  const b = el('button', 'btn btn--ghost');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', () => {
    run();
  });
  return b;
}
