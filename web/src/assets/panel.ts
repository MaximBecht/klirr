// The library, a panel beside the rig: everything there is to build rigs from, with a search, and what to
// do with it. Entries are dragged onto the canvas, or used where they fit best.

import './panel.css';

import { AudioPlayer, type AudioPlayerOptions, type Track } from '../ui/audio-player';
import { isElement } from '../ui/dom';
import { icon, kindIcon, setIcon, setLabel } from '../ui/icons';
import { el } from '../ui/knob';
import { VirtualList } from '../ui/virtual-list';
import { choose, chooseAll, NOTHING, only, type Choice, type How } from './choice';
import { AssetFilters, ICONS } from './filters';
import {
  assetKey,
  findAssets,
  PLACE_NAMES,
  type Asset,
  type AssetFilter,
  type AssetKind,
} from './library';
import { hasOwnTags, TagEditor } from './tag-editor';
import { FAVOURITE, hasTag, tagKey, type TagChange } from './tags';

/** What an entry of the library is, while it is dragged: its kind and id, as in `assetKey`. */
export const ASSET_TYPE = 'application/x-klirr-asset';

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
  /** Changes the tags of assets; none of them is a preset. */
  tag: (assets: readonly Asset[], change: TagChange) => void;
  /** What there is to hear or see of an asset, if there is. */
  track: (asset: Asset) => Track | null;
  player: AudioPlayerOptions;
  /** The folder the files are in, if they are in one. */
  folder?: { path: () => string; open: () => void; choose: () => void } | undefined;
}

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
  private readonly filters: AssetFilters;
  private readonly list = el('div', 'assets-list');
  private readonly rows: VirtualList;
  private readonly empty = el('div', 'assets-empty');
  private readonly details = el('div', 'assets-details');
  private readonly count = el('span', 'assets-count');
  // What is in the details. The parts stay, so that what is typed there does, too.
  private readonly none = nothingChosen();
  private readonly title = el('div', 'assets-title');
  private readonly name = el('strong', 'assets-name');
  private readonly star = el('button', 'assets-star');
  private readonly more = el('button', 'assets-more');
  private readonly player: AudioPlayer;
  private readonly about = el('div', 'assets-about');
  private readonly tags: TagEditor;
  private readonly facts = el('dl', 'assets-facts');
  private readonly buttons = el('div', 'assets-buttons');
  /** What the buttons are for: they stay while it is the same, with what they are about to do. */
  private buttonsFor = '';
  private assets: readonly Asset[] = [];
  private shown: readonly Asset[] = [];
  /** Of what is shown (see `assetKey`). */
  private keys: readonly string[] = [];
  private places: ReadonlyMap<string, number> = new Map();
  private choice: Choice = NOTHING;
  /**
   * What was given other tags since the filter changed. It stays in the list, whatever tags are
   * asked for: it may be given more.
   */
  private held: ReadonlySet<string> = new Set();

  constructor(private readonly on: AssetActions) {
    const { element, list, empty, details, count } = this;
    this.filters = new AssetFilters(() => {
      this.held = new Set();
      this.render();
      // The best is at the top.
      list.scrollTop = 0;
    });
    this.filters.search.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      list.focus();
      if (this.activeAt() < 0) this.choose(0);
    });

    this.rows = new VirtualList(list, 'assets-row', (at) => this.drawRow(at));
    list.tabIndex = 0;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Assets');
    list.setAttribute('aria-multiselectable', 'true');
    list.addEventListener('keydown', (e) => {
      this.onKey(e);
    });
    list.addEventListener('click', (e) => {
      const row = rowOf(e.target);
      const how = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one';
      // What is clicked is in view, and must stay where it is for a second click.
      if (row) this.choose(Number(row.dataset.at), how, false);
    });
    list.addEventListener('dblclick', (e) => {
      if (rowOf(e.target) && !e.shiftKey && !e.ctrlKey && !e.metaKey) this.useChosen();
    });
    list.addEventListener('dragstart', (e) => {
      const row = rowOf(e.target);
      const at = Number(row?.dataset.at);
      const asset = row && this.shown[at];
      if (!asset || !e.dataTransfer) return;
      this.choose(at, 'one', false);
      e.dataTransfer.setData(ASSET_TYPE, assetKey(asset));
      e.dataTransfer.effectAllowed = 'copy';
    });
    empty.setAttribute('role', 'status');

    details.setAttribute('role', 'group');
    details.setAttribute('aria-label', 'Chosen asset');
    this.tags = new TagEditor({
      change: (change) => {
        this.tagChosen(change);
      },
      open: (tag) => {
        this.filters.addTag(tag);
      },
    });
    this.player = new AudioPlayer(on.player);
    const { title, name, star, more, player, about, tags, facts, buttons } = this;
    star.type = more.type = 'button';
    star.append(icon('star'));
    star.addEventListener('click', () => {
      const isOn = star.getAttribute('aria-pressed') === 'true';
      this.tagChosen(isOn ? { remove: [FAVOURITE] } : { add: [FAVOURITE] });
    });
    more.append(icon('chevron'));
    more.addEventListener('click', () => {
      this.openDetails(!element.classList.contains('is-open'));
    });
    this.openDetails(false);
    title.append(name, star, more);
    about.append(tags.element, facts);
    details.append(this.none, title, player.element, about, buttons);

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
    element.append(this.filters.element, list, empty, details, foot);
  }

  /** The kind of asset that is shown; null for all. */
  get kind(): AssetKind | null {
    return this.filters.value.kind;
  }

  focus(): void {
    this.filters.search.focus();
  }

  /** The window it is in view in; null while it is in none. */
  setView(view: Window | null): void {
    this.rows.setView(view);
    this.player.setView(view);
  }

  /** Stops the sound that is listened to. */
  stopPlayer(): void {
    this.player.stop();
  }

  /** Shows these assets, as far as the search lets them through. */
  show(assets: readonly Asset[]): void {
    this.assets = assets;
    this.render();
  }

  /** Chooses an asset, in view: one that was just added. */
  reveal(asset: Pick<Asset, 'kind' | 'id'>): void {
    const key = assetKey(asset);
    this.choice = only(key);
    if (!findAssets(this.assets, this.filters.value, this.held).some((a) => assetKey(a) === key)) {
      this.filters.clear();
    }
    this.render();
    this.rows.scrollTo(this.activeAt());
  }

  private render(): void {
    const filter = this.filters.value;
    const any = findAssets(this.assets, { ...filter, kind: null }, this.held);
    const found = filter.kind === null ? any : any.filter((a) => a.kind === filter.kind);
    this.shown = found;
    this.keys = found.map(assetKey);
    this.places = new Map(this.keys.map((key, i) => [key, i]));
    this.filters.show(this.assets, any, found);
    this.list.hidden = found.length === 0;
    this.empty.hidden = found.length > 0;
    this.empty.textContent = emptyText(filter);
    this.count.textContent = `${found.length} of ${this.assets.length}`;
    this.rows.show(found.length, this.activeAt());
    this.renderChosen();
  }

  /** An entry of the list. While all kinds are shown, it says what it is, too. */
  private drawRow(at: number): HTMLElement {
    const asset = this.shown[at];
    if (!asset) return el('div');
    const e = row(asset, this.kind === null);
    e.id = rowId(at);
    e.dataset.at = String(at);
    e.setAttribute('aria-posinset', String(at + 1));
    e.setAttribute('aria-setsize', String(this.shown.length));
    this.markRow(e, at);
    return e;
  }

  private markRow(e: HTMLElement, at: number): void {
    const { chosen, active } = this.choice;
    const key = this.keys[at] ?? '';
    e.setAttribute('aria-selected', String(chosen.has(key)));
    e.classList.toggle('is-active', key === active && chosen.size > 1);
  }

  private activeAt(): number {
    return this.places.get(this.choice.active ?? '') ?? -1;
  }

  /** What is chosen, of what is shown: nothing happens to what one does not see. */
  private get chosen(): readonly Asset[] {
    const { chosen } = this.choice;
    const at = [...chosen].map((key) => this.places.get(key) ?? -1).filter((i) => i >= 0);
    return at.sort((a, b) => a - b).flatMap((i) => this.shown[i] ?? []);
  }

  private choose(at: number, how: How = 'one', scroll = true): void {
    this.choice = choose(this.keys, this.choice, at, how);
    this.showChoice(scroll);
  }

  private showChoice(scroll: boolean): void {
    this.rows.keep(this.activeAt());
    if (scroll) this.rows.scrollTo(this.activeAt());
    this.renderChosen();
  }

  private useChosen(): void {
    const { chosen } = this;
    const [asset] = chosen;
    if (asset && chosen.length === 1 && asset.place !== 'missing') this.on.use(asset);
  }

  private tagChosen(change: TagChange): void {
    const assets = this.chosen.filter(hasOwnTags);
    if (assets.length === 0) return;
    this.held = new Set([...this.held, ...assets.map(assetKey)]);
    this.on.tag(assets, change);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.altKey) return;
    const isCtrl = e.ctrlKey || e.metaKey;
    if (isCtrl && e.key.toLowerCase() === 'a' && !e.shiftKey) {
      this.choice = chooseAll(this.keys, this.choice);
      this.showChoice(false);
      e.preventDefault();
      return;
    }
    if (isCtrl) return;
    const at = this.activeAt();
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + 10,
      PageUp: at - 10,
      Home: 0,
      End: this.shown.length - 1,
    }[e.key];
    if (to !== undefined) this.choose(to, e.shiftKey ? 'range' : 'one');
    else if (e.key === ' ') this.player.toggle();
    else if (e.key === 'Enter') this.useChosen();
    else return;
    e.preventDefault();
  }

  /** In a low panel the details are one line, until they are opened over the list. */
  private openDetails(isOpen: boolean): void {
    this.element.classList.toggle('is-open', isOpen);
    this.more.setAttribute('aria-expanded', String(isOpen));
    const label = isOpen ? 'Back to the list' : 'More about it';
    this.more.title = label;
    this.more.setAttribute('aria-label', label);
  }

  /** Marks what is chosen, and says more about it. */
  private renderChosen(): void {
    for (const [at, e] of this.rows) this.markRow(e, at);
    const active = this.activeAt();
    if (active >= 0) this.list.setAttribute('aria-activedescendant', rowId(active));
    else this.list.removeAttribute('aria-activedescendant');

    const { chosen } = this;
    const [first] = chosen;
    const { details, none, title, about, buttons, name, star, tags } = this;
    // It has its place before there is something in it: a list that got lower with the first click
    // would move away under the second.
    details.hidden = this.shown.length === 0;
    none.hidden = first !== undefined;
    title.hidden = about.hidden = buttons.hidden = first === undefined;
    this.player.show(first && chosen.length === 1 ? this.on.track(first) : null);
    if (!first) {
      this.openDetails(false);
      return;
    }
    const isOne = chosen.length === 1;
    name.textContent = isOne ? first.name : `${chosen.length} chosen`;
    const facts = isOne ? factsOf(first) : [];
    this.facts.replaceChildren(...facts.flatMap(describeFact));
    // A low panel has no room for the facts.
    name.title = [name.textContent, ...facts.map(([what, value]) => `${what}: ${value}`)].join(
      '\n',
    );
    const own = chosen.filter(hasOwnTags);
    star.hidden = own.length === 0;
    const isFavourite = own.every((a) => hasTag(a, FAVOURITE));
    star.setAttribute('aria-pressed', String(isFavourite));
    star.title = isFavourite ? 'No favourite any more' : 'Make it a favourite';
    star.setAttribute('aria-label', 'Favourite');
    tags.show(chosen, this.assets);
    this.renderButtons(chosen);
  }

  private renderButtons(chosen: readonly Asset[]): void {
    const [asset] = chosen;
    const isOne = chosen.length === 1;
    const what = isOne && asset ? `${asset.place} ${asset.name} ${assetKey(asset)}` : '';
    if (what === this.buttonsFor) return;
    this.buttonsFor = what;
    this.buttons.replaceChildren(...(isOne && asset ? this.buttonsOf(asset) : []));
  }

  /** What can be done with it. */
  private buttonsOf(asset: Asset): HTMLElement[] {
    const { on } = this;
    const buttons: HTMLElement[] = [];
    if (asset.place === 'missing') {
      const add = textButton('ADD ITS FILE…', () => {
        on.addFiles(asset);
      });
      add.title = 'It is found by what is in it: the file may have another name by now';
      buttons.push(add);
    } else {
      const use = textButton(USE[asset.kind], () => {
        on.use(asset);
      });
      use.title = USE_NOTES[asset.kind];
      use.classList.add('assets-use');
      buttons.push(use);
    }
    if (on.canReveal(asset)) {
      buttons.push(
        textButton('SHOW IN FOLDER', () => {
          on.reveal(asset);
        }),
      );
    }
    if (on.canRemove(asset)) buttons.push(this.deleteButton(asset));
    return buttons;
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

function emptyText({ text, kind, place, folder, tags }: AssetFilter): string {
  if (text.trim() !== '' || folder !== null || tags.length > 0) return 'Nothing found';
  if (place === 'missing') return 'Nothing is missing: every rig has its files';
  if (kind === 'preset') return 'No presets yet: save this rig as one, above';
  if (kind === 'lane') return 'No lanes yet: group nodes into one, and save it';
  return 'Nothing here yet: add files, or drop them here';
}

/** What is known about an asset. */
function factsOf(asset: Asset): (readonly [string, string])[] {
  const facts: (readonly [string, string])[] = [
    ['Where', PLACE_NAMES[asset.place]],
    ['Folder', asset.folder],
    ['About', asset.place === 'here' ? asset.about : ''],
    ...asset.facts,
    ['Used in', asset.usedIn.join(', ')],
  ];
  return facts.filter(([, value]) => value !== '');
}

function describeFact([what, value]: readonly [string, string]): HTMLElement[] {
  const dt = el('dt');
  dt.textContent = what;
  const dd = el('dd');
  dd.textContent = value;
  return [dt, dd];
}

function nothingChosen(): HTMLElement {
  const e = el('p', 'assets-none');
  e.textContent =
    'Choose something to see more about it, or several with Ctrl or Shift, to tag them. Double-click to use it.';
  return e;
}

const rowId = (at: number) => `asset-${at}`;

function rowOf(target: EventTarget | null): HTMLElement | null {
  return isElement(target) ? target.closest<HTMLElement>('.assets-row') : null;
}

function row(asset: Asset, withKind: boolean): HTMLElement {
  const e = el('div', 'assets-row');
  e.dataset.place = asset.place;
  e.setAttribute('role', 'option');
  e.draggable = asset.place !== 'missing';
  const name = el('span', 'assets-row-name');
  name.textContent = asset.name;
  const about = el('span', 'assets-row-about');
  about.textContent = [withKind ? KIND[asset.kind] : '', asset.about].filter(Boolean).join(' · ');
  const others = asset.tags.filter((t) => tagKey(t) !== tagKey(FAVOURITE));
  if (others.length > 0) {
    const tags = el('span', 'assets-row-tags');
    tags.textContent = others.map((t) => `#${t}`).join(' ');
    about.append(' ', tags);
  }
  const mark = el('span', 'assets-mark');
  mark.title = PLACE_NAMES[asset.place];
  e.title = [asset.name, asset.folder, about.textContent].filter(Boolean).join('\n');
  e.append(kindIcon(ICONS[asset.kind]), name, mark, about);
  if (others.length < asset.tags.length) name.append(icon('star'));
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
