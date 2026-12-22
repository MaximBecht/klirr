import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, movePanel, placeOf, setOpen } from './dock-layout';
import {
  configRigStore,
  loadHints,
  loadLayout,
  saveHints,
  saveLayout,
  storageRigStore,
} from './store';

function memory(entries: Record<string, string> = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}

describe('the layout of the panels', () => {
  it('is the usual one at first, and then as it was left', () => {
    const store = storageRigStore(memory());
    expect(loadLayout(store)).toEqual(DEFAULT_LAYOUT);
    const layout = movePanel(DEFAULT_LAYOUT, 'inspector', 'left');
    saveLayout(store, layout);
    expect(loadLayout(store)).toEqual(layout);
  });

  it('has the library open if that is what an older version kept', () => {
    const storage = memory({ 'klirr.library-open': 'true' });
    const store = storageRigStore(storage);
    expect(placeOf(loadLayout(store), 'library').open).toBe(true);
    saveLayout(store, setOpen(DEFAULT_LAYOUT, 'library', false));
    expect(placeOf(loadLayout(store), 'library').open).toBe(false);
  });

  it('survives a broken entry', () => {
    const broken = memory({ 'klirr.rig-layout': '{"panels":[' });
    expect(loadLayout(storageRigStore(broken))).toEqual(DEFAULT_LAYOUT);
  });

  it('is one field of the settings file', () => {
    const config: Record<string, unknown> = { libraryOpen: true };
    const store = configRigStore(
      () => config,
      (field, value) => {
        config[field] = value;
      },
      storageRigStore(undefined),
    );
    expect(placeOf(loadLayout(store), 'library').open).toBe(true);
    saveLayout(store, DEFAULT_LAYOUT);
    expect(config).toEqual({ libraryOpen: true, layout: DEFAULT_LAYOUT });
  });
});

describe('the line of hints', () => {
  it('is there until it is hidden', () => {
    const store = storageRigStore(memory());
    expect(loadHints(store)).toBe(true);
    saveHints(store, false);
    expect(loadHints(store)).toBe(false);
    saveHints(store, true);
    expect(loadHints(store)).toBe(true);
  });
});
