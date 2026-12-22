import { describe, expect, it, vi } from 'vitest';
import { COMMAND_IDS, COMMANDS, FIXED, fixedFor } from './commands';
import { comboOf, isPlain, isTyping, keptBy, parseCombo, showCombo } from './keys';
import { loadShortcuts, Shortcuts, storeShortcuts } from './shortcuts';

/** A key press: `ctrl+shift` and the key, as the browser reports it. */
function press(key: string, modifiers = '') {
  const has = (m: string) => modifiers.includes(m);
  return {
    key,
    ctrlKey: has('ctrl'),
    metaKey: has('meta'),
    altKey: has('alt'),
    shiftKey: has('shift'),
    isComposing: false,
    getModifierState: (m: string) => m === 'AltGraph' && has('gr'),
  };
}

describe('key combinations', () => {
  it.each([
    ['a letter with Ctrl', press('g', 'ctrl'), 'Mod+G'],
    ['Command does the same', press('g', 'meta'), 'Mod+G'],
    ['Shift with a letter', press('G', 'ctrl shift'), 'Mod+Shift+G'],
    ['Caps Lock is no Shift', press('G', 'ctrl'), 'Mod+G'],
    ['Shift is part of a character', press('?', 'shift'), '?'],
    ['a character on its own key', press('#'), '#'],
    ['a letter without a capital', press('ß', 'ctrl'), 'Mod+ß'],
    ['an umlaut', press('ö', 'ctrl'), 'Mod+Ö'],
    ['the plus sign', press('+', 'ctrl'), 'Mod++'],
    ['the space bar', press(' ', 'ctrl shift'), 'Mod+Shift+Space'],
    ['a key with a name', press('F5', 'shift alt'), 'Alt+Shift+F5'],
    ['AltGr types a character', press('@', 'gr ctrl alt'), '@'],
    ['AltGr with nothing on it', press('g', 'gr ctrl alt'), null],
    ['a modifier alone', press('Control', 'ctrl'), null],
    ['a dead key', press('Dead'), null],
    ['a key of the volume', press('AudioVolumeUp'), null],
  ])('%s', (_, event, combo) => {
    expect(comboOf(event)).toBe(combo);
  });

  it('are nothing while a word is composed', () => {
    expect(comboOf({ ...press('a'), isComposing: true })).toBeNull();
  });

  it('are read in any order, and written in one', () => {
    expect(parseCombo('Shift+Mod+g')).toBe('Mod+Shift+G');
    expect(parseCombo('Mod++')).toBe('Mod++');
    expect(parseCombo('+')).toBe('+');
    for (const broken of ['', 'Mod+', 'Hyper+G', 'Mod+Nothing', 7, null, undefined, {}]) {
      expect(parseCombo(broken)).toBeNull();
    }
  });

  it.each([
    ['Mod+Shift+G', 'Ctrl+Shift+G', '⇧⌘G', 'Control+Shift+G', 'Meta+Shift+G'],
    ['Alt+F2', 'Alt+F2', '⌥F2', 'Alt+F2', 'Alt+F2'],
    ['Delete', 'Del', '⌦', 'Delete', 'Delete'],
    ['Backspace', 'Backspace', '⌫', 'Backspace', 'Backspace'],
    ['Mod++', 'Ctrl++', '⌘+', 'Control+Plus', 'Meta+Plus'],
    ['Mod+,', 'Ctrl+,', '⌘,', 'Control+,', 'Meta+,'],
  ])('%s is shown for each platform', (combo, text, macText, aria, macAria) => {
    expect(showCombo(combo, false)).toEqual({ text, aria });
    expect(showCombo(combo, true)).toEqual({ text: macText, aria: macAria });
  });

  it('know what types something', () => {
    expect(['G', '?', 'Space', 'Shift+Home', 'Delete'].every(isPlain)).toBe(true);
    expect(['F5', 'Shift+F5', 'Mod+G', 'Alt+G'].some(isPlain)).toBe(false);
    expect(['G', 'Alt+G', 'Mod+Z', 'Mod+A', 'Mod+ArrowLeft'].every(isTyping)).toBe(true);
    expect(['Mod+G', 'Mod+,', 'F5', 'Alt+F5', 'Mod+Enter'].some(isTyping)).toBe(false);
  });

  it('know who keeps them', () => {
    expect(keptBy('Mod+T', true, false)).toBe('the browser');
    expect(keptBy('Mod+Shift+N', true, false)).toBe('the browser');
    expect(keptBy('Mod+T', false, false)).toBeNull();
    expect(keptBy('Alt+F4', false, false)).toBe('the system');
    expect(keptBy('Mod+Q', false, true)).toBe('macOS');
    expect(keptBy('Mod+K', true, false)).toBeNull();
  });
});

describe('the list of commands', () => {
  it('has every combination in its one form, and only once', () => {
    for (const mac of [false, true]) {
      const all = COMMAND_IDS.flatMap(
        (id) => (mac ? COMMANDS[id].macKeys : undefined) ?? COMMANDS[id].keys,
      );
      expect(new Set(all).size).toBe(all.length);
      for (const combo of all) {
        expect(parseCombo(combo)).toBe(combo);
        expect(fixedFor(combo)).toBeUndefined();
        expect(keptBy(combo, true, mac)).toBeNull();
      }
    }
    for (const combo of FIXED.flatMap((f) => [...f.keys, ...(f.also ?? [])])) {
      expect(parseCombo(combo)).toBe(combo);
    }
  });
});

function make(stored?: unknown, mac = false) {
  const keep = vi.fn<(stored: Record<string, unknown>) => void>();
  return { keep, shortcuts: new Shortcuts({ stored, keep, mac }) };
}

describe('the shortcuts', () => {
  it('start with the defaults, which differ on a Mac', () => {
    const { shortcuts } = make();
    expect(shortcuts.keysOf('undo')).toEqual(['Mod+Z']);
    expect(shortcuts.labelOf('delete')?.text).toBe('Del');
    expect(make(undefined, true).shortcuts.labelOf('delete')?.text).toBe('⌫');
    expect(shortcuts.labelOf('tuner')).toBeUndefined();
    expect(shortcuts.isChanged()).toBe(false);
  });

  it('keep only what differs', () => {
    const { shortcuts, keep } = make();
    const heard = vi.fn();
    shortcuts.onChange(heard);
    shortcuts.set('tuner', ['T', 'T']);
    expect(keep).toHaveBeenLastCalledWith({ tuner: ['T'] });
    shortcuts.set('redo', []);
    expect(keep).toHaveBeenLastCalledWith({ tuner: ['T'], redo: [] });
    // The order does not count.
    shortcuts.set('redo', ['Mod+Shift+Z', 'Mod+Y']);
    expect(keep).toHaveBeenLastCalledWith({ tuner: ['T'] });
    expect(shortcuts.labelOf('redo')?.text).toBe('Ctrl+Y');
    expect(shortcuts.isChanged('tuner')).toBe(true);
    shortcuts.resetAll();
    expect(keep).toHaveBeenLastCalledWith({});
    expect(heard).toHaveBeenCalledTimes(4);
  });

  it('never have two commands on one combination', () => {
    const { shortcuts, keep } = make();
    expect(shortcuts.conflicts('undo', ['Mod+Z', 'Mod+Y'])).toEqual([
      { combo: 'Mod+Y', owner: 'redo' },
    ]);
    shortcuts.set('undo', ['Mod+Z', 'Mod+Y']);
    expect(shortcuts.keysOf('redo')).toEqual(['Mod+Shift+Z']);
    expect(shortcuts.ownerOf('Mod+Y')).toBe('undo');
    expect(keep).toHaveBeenLastCalledWith({ undo: ['Mod+Z', 'Mod+Y'], redo: ['Mod+Shift+Z'] });
  });

  it('come back as they were kept', () => {
    const { shortcuts, keep } = make();
    shortcuts.set('group', ['Mod+Z']);
    const again = make(keep.mock.lastCall?.[0]).shortcuts;
    for (const id of COMMAND_IDS) expect(again.keysOf(id)).toEqual(shortcuts.keysOf(id));
    shortcuts.load({});
    expect(shortcuts.keysOf('undo')).toEqual(['Mod+Z']);
  });

  it('take the defaults for what is broken', () => {
    for (const stored of [null, 'keys', 7, [], ['undo'], { undo: 'Mod+U' }, { undo: [7, 'x+'] }]) {
      expect(make(stored).shortcuts.isChanged()).toBe(false);
    }
    // What can be read of a list counts; what is fixed does not.
    const { shortcuts } = make({ undo: ['nothing', 'mod+u', 'Mod+U'], redo: ['Escape'] });
    expect(shortcuts.keysOf('undo')).toEqual(['Mod+U']);
    expect(shortcuts.keysOf('redo')).toEqual(['Mod+Y', 'Mod+Shift+Z']);
  });

  it('let what the user chose come before a default, and only once', () => {
    const { shortcuts } = make({ tuner: ['Mod+G', 'F2'], fit: ['F2'] });
    expect(shortcuts.keysOf('tuner')).toEqual(['Mod+G', 'F2']);
    expect(shortcuts.keysOf('group')).toEqual([]);
    expect(shortcuts.keysOf('fit')).toEqual([]);
  });

  it('keep what a newer Klirr has', () => {
    const { shortcuts, keep } = make({ 'node:looper': ['F9'] });
    shortcuts.set('fit', ['F']);
    expect(keep).toHaveBeenLastCalledWith({ 'node:looper': ['F9'], fit: ['F'] });
    shortcuts.resetAll();
    expect(keep).toHaveBeenLastCalledWith({ 'node:looper': ['F9'] });
  });

  it('are kept in a storage that may be broken, full or missing', () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
    expect(loadShortcuts(storage)).toBeUndefined();
    expect(storeShortcuts(storage, { fit: ['F'] })).toBe(true);
    expect(loadShortcuts(storage)).toEqual({ fit: ['F'] });
    items.set('klirr.shortcuts', '{');
    expect(loadShortcuts(storage)).toBeUndefined();
    const full = () => {
      throw new Error('full');
    };
    expect(storeShortcuts({ setItem: full }, {})).toBe(false);
    expect(storeShortcuts(undefined, {})).toBe(false);
  });
});
