// Everything that a key can do, and the keys it has at first. The handlers, the menus, the tooltips
// and the settings all go by this list; `shortcuts.ts` has the keys as the user set them.
//
// A new command is one more entry here, and what it does is handed to `Shortcuts.provide`. Those
// that nobody provides are not there: the amp page has no undo.

import type { Combo } from './keys';

export interface Command {
  name: string;
  group: CommandGroup;
  /** The keys at first; the menus show the first of them. */
  keys: readonly Combo[];
  /** The same on a Mac, if they are others there. */
  macKeys?: readonly Combo[];
  /**
   * Where the keys count: everywhere; not in a field, which has its own undo; or only on the
   * canvas, and not in a panel with keys of its own either.
   */
  scope: 'everywhere' | 'rig' | 'canvas';
  /** Whether it goes on while the keys are held down. */
  repeats?: boolean;
  /** Other words that someone may search for. */
  keywords?: string;
}

export const COMMAND_GROUPS = ['Sound', 'Panels and windows', 'Edit', 'View'] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

const PANELS = { group: 'Panels and windows', keys: [], scope: 'everywhere' } as const;
const VIEW = { group: 'View', keys: [], scope: 'everywhere' } as const;

const LIST = {
  engage: {
    name: 'Engage / Stop',
    group: 'Sound',
    keys: [],
    scope: 'everywhere',
    keywords: 'start play audio on off',
  },
  bypass: {
    name: 'Bypass all',
    group: 'Sound',
    keys: [],
    scope: 'everywhere',
    keywords: 'dry signal on off',
  },

  presets: { ...PANELS, name: 'Presets' },
  library: { ...PANELS, name: 'Library', keywords: 'NAM models cabinets samples' },
  inspector: { ...PANELS, name: 'Inspector' },
  cabinet: { ...PANELS, name: 'Cabinet', keywords: 'IR impulse response' },
  tuner: { ...PANELS, name: 'Tuner' },
  metronome: { ...PANELS, name: 'Metronome' },
  settings: { ...PANELS, name: 'Settings', keys: ['Mod+,'] },
  help: { ...PANELS, name: 'Help' },

  undo: { name: 'Undo', group: 'Edit', keys: ['Mod+Z'], scope: 'rig', repeats: true },
  redo: {
    name: 'Redo',
    group: 'Edit',
    keys: ['Mod+Y', 'Mod+Shift+Z'],
    scope: 'rig',
    repeats: true,
  },
  selectAll: { name: 'Select all', group: 'Edit', keys: ['Mod+A'], scope: 'canvas' },
  duplicate: { name: 'Duplicate', group: 'Edit', keys: [], scope: 'canvas', keywords: 'copy' },
  delete: {
    name: 'Delete',
    group: 'Edit',
    keys: ['Delete', 'Backspace'],
    macKeys: ['Backspace', 'Delete'],
    scope: 'canvas',
    keywords: 'remove',
  },
  group: { name: 'Group into a lane', group: 'Edit', keys: ['Mod+G'], scope: 'everywhere' },
  ungroup: { name: 'Ungroup', group: 'Edit', keys: ['Mod+Shift+G'], scope: 'everywhere' },
  add: { name: 'Add…', group: 'Edit', keys: [], scope: 'everywhere', keywords: 'node pedal amp' },
  tidy: { name: 'Tidy up', group: 'Edit', keys: [], scope: 'everywhere', keywords: 'align' },

  zoomIn: { ...VIEW, name: 'Zoom in', repeats: true },
  zoomOut: { ...VIEW, name: 'Zoom out', repeats: true },
  fit: { ...VIEW, name: 'Fit the rig', keywords: 'zoom whole all' },
} as const satisfies Record<string, Command>;

export type CommandId = keyof typeof LIST;
export const COMMANDS: Readonly<Record<CommandId, Command>> = LIST;
export const COMMAND_IDS = Object.keys(LIST) as CommandId[];

/** Keys that stay what they are, with the reason. */
export interface FixedKeys {
  name: string;
  why: string;
  keys: readonly Combo[];
  /** More of them, which are not shown. */
  also?: readonly Combo[];
  /** Whether it is only there with the rig. */
  rig?: boolean;
}

const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

export const FIXED: readonly FixedKeys[] = [
  {
    name: 'Copy, cut and paste',
    why: 'They work with the clipboard of your computer, which goes by these keys.',
    keys: ['Mod+C', 'Mod+X', 'Mod+V'],
    also: ['Mod+Insert', 'Shift+Delete', 'Shift+Insert'],
    rig: true,
  },
  {
    name: 'Move what is selected',
    why: 'By one step of the grid, or by four with Shift.',
    keys: ARROWS,
    also: ARROWS.map((key) => `Shift+${key}`),
    rig: true,
  },
  {
    name: 'Turn a knob, or go through a list',
    why: 'As in any other program. Shift turns a knob in fine steps.',
    keys: ARROWS,
    also: ARROWS.map((key) => `Shift+${key}`),
  },
  {
    name: 'Menu of a node or a lane',
    why: 'The same keys as a right click everywhere on your computer.',
    keys: ['ContextMenu', 'Shift+F10'],
    rig: true,
  },
  {
    name: 'Go to the next control',
    why: 'So that everything can be reached without a mouse.',
    keys: ['Tab'],
    also: ['Shift+Tab'],
  },
  {
    name: 'Cancel, or close what is open',
    why: 'So that there is always a way out.',
    keys: ['Escape'],
    also: ['Shift+Escape'],
  },
];

/** What a combination always means; undefined if it is free to use. */
export function fixedFor(combo: Combo, hasRig = true): FixedKeys | undefined {
  const all = FIXED.filter((f) => f.keys.includes(combo) || f.also?.includes(combo));
  return all.find((f) => hasRig || !f.rig) ?? all[0];
}
