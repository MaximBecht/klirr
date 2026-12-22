// The rig as it was left, and what its nodes' settings need, kept between visits: in the
// window's storage, or in the desktop app's settings file.

import { readTags, storedTags, type TagMap } from '../assets/tags';
import { DEFAULT_LAYOUT, readLayout, setOpen, type DockLayout } from './dock-layout';
import { graphFromDocument, graphToDocument, type Catalogue, type Graph } from '../graph';
import type { PresetView } from './gallery-filter';

/** What is kept, by the name it has in the settings file, and its key in the storage. */
const KEYS = {
  rig: 'klirr.rig.v1',
  interfaceDbu: 'klirr.interface-dbu',
  layout: 'klirr.rig-layout',
  presetView: 'klirr.preset-view',
  /** From before the library was one of several panels; only read. */
  libraryOpen: 'klirr.library-open',
  tourSeen: 'klirr.tour-seen',
  hints: 'klirr.hints',
  tags: 'klirr.tags',
  previewVolume: 'klirr.preview-volume',
} as const;

export type RigField = keyof typeof KEYS;

/** Where the rig is kept. */
export interface RigStore {
  /** What is there, unchecked; undefined if nothing is. */
  read(field: RigField): unknown;
  write(field: RigField, value: unknown): void;
}

/** Keeps the rig in the window's storage. */
export function storageRigStore(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
): RigStore {
  return {
    read(field) {
      try {
        const text = storage?.getItem(KEYS[field]);
        return text ? (JSON.parse(text) as unknown) : undefined;
      } catch {
        return undefined;
      }
    },
    write(field, value) {
      try {
        storage?.setItem(KEYS[field], JSON.stringify(value));
      } catch {
        // Storage full or disabled (private mode): the rig just is not remembered.
      }
    },
  };
}

/**
 * Keeps the rig in the settings file: `get` has its fields, and `set` writes one. What it does
 * not have yet comes from `before`, where the rig was kept until then.
 */
export function configRigStore(
  get: () => Partial<Record<RigField, unknown>>,
  set: (field: RigField, value: unknown) => void,
  before: RigStore,
): RigStore {
  return {
    read(field) {
      const value = get()[field];
      return value === undefined ? before.read(field) : value;
    },
    write: set,
  };
}

/** The stored rig; null if there is none (or nothing usable is left of it). */
export function loadRig(store: RigStore, cat: Catalogue): Graph | null {
  const stored = store.read('rig');
  if (stored === undefined) return null;
  const g = graphFromDocument(stored, cat);
  return Object.keys(g.nodes).length > 0 ? g : null;
}

export function saveRig(store: RigStore, g: Graph): void {
  store.write('rig', graphToDocument(g));
}

/** How the presets are shown. */
export function loadPresetView(store: RigStore): PresetView {
  const { layout, sort } = (store.read('presetView') ?? {}) as Partial<Record<string, unknown>>;
  return {
    layout: layout === 'list' ? 'list' : 'cards',
    sort: sort === 'saved' ? 'saved' : 'name',
  };
}

export function savePresetView(store: RigStore, view: PresetView): void {
  store.write('presetView', view);
}

/** The input level (dBu) the user's audio interface clips at; null if they have not said. */
export function loadInterfaceDbu(store: RigStore): number | null {
  const dbu = store.read('interfaceDbu');
  return typeof dbu === 'number' && Number.isFinite(dbu) ? dbu : null;
}

export function saveInterfaceDbu(store: RigStore, dbu: number | null): void {
  store.write('interfaceDbu', dbu);
}

/** The panels beside the canvas, as they were left. */
export function loadLayout(store: RigStore): DockLayout {
  const wasOpen = store.read('libraryOpen') === true;
  return readLayout(store.read('layout'), setOpen(DEFAULT_LAYOUT, 'library', wasOpen));
}

export function saveLayout(store: RigStore, layout: DockLayout): void {
  store.write('layout', layout);
}

/** Whether the tour was taken, or skipped. */
export function loadTourSeen(store: RigStore): boolean {
  return store.read('tourSeen') === true;
}

export function saveTourSeen(store: RigStore): void {
  store.write('tourSeen', true);
}

/** Whether the line of hints is shown below the canvas; it is until the user hides it. */
export function loadHints(store: RigStore): boolean {
  return store.read('hints') !== false;
}

export function saveHints(store: RigStore, visible: boolean): void {
  store.write('hints', visible);
}

/** The user's tags in the library, by asset. */
export function loadTags(store: RigStore): TagMap {
  return readTags(store.read('tags'));
}

/** Keeps the tags; false if there is no room for them. */
export function saveTags(store: RigStore, tags: TagMap): boolean {
  store.write('tags', storedTags(tags));
  return JSON.stringify(storedTags(loadTags(store))) === JSON.stringify(storedTags(tags));
}

/** How loud the library plays a file to listen to, from 0 to 1. */
export function loadPreviewVolume(store: RigStore): number {
  const volume = store.read('previewVolume');
  return typeof volume === 'number' && volume >= 0 && volume <= 1 ? volume : 0.7;
}

export function savePreviewVolume(store: RigStore, volume: number): void {
  store.write('previewVolume', volume);
}
