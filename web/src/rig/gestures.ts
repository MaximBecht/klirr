// What can be done on the canvas that nothing on it says: for the line below it and the Help.

import './gestures.css';

import { el } from '../ui/knob';
import type { Shortcuts } from '../ui/shortcuts';

export interface Gesture {
  how: string;
  /** In a few words. */
  what: string;
  /** The rest, for the Help. */
  more?: string;
  /** Only in the Help. */
  rare?: boolean;
  /** Other words that someone may search the Help for. */
  keywords?: string;
}

/** What tells the keys of a command. */
type Keys = Pick<Shortcuts, 'labelOf'>;

/** The most useful ones first: where there is no room for all of them, the last ones go. */
const gestures = (keys: Keys): readonly Gesture[] => [
  {
    how: 'Click a red light',
    what: 'on / bypassed',
    keywords: 'mute switch bypass off',
    more: 'Every node and lane has one in its top right corner. The silver footswitch of a pedal does the same.',
  },
  {
    how: 'Right-click',
    what: 'add / node menu',
    keywords: 'context insert delete copy',
    more: 'On a node or a lane: all that can be done with it, such as bypass, duplicate, group and delete. On an empty spot it adds a node, on a cable it puts one into it. A double-click on an empty spot, or + ADD, adds one too.',
  },
  {
    how: 'Drag jack to jack',
    what: 'plug a cable',
    keywords: 'connect patch wire',
    more: 'Let go on an empty spot to add a node there. Colours only tell cables apart; a double cable is stereo.',
  },
  { how: 'Double-click a cable', what: 'unplug it', keywords: 'disconnect remove delete wire' },
  {
    how: 'Drag / scroll',
    what: 'move / zoom',
    keywords: 'pan navigate',
    more: 'Drag an empty spot to move the view. To turn a knob by scrolling, click it first.',
  },
  {
    how: 'Shift-drag',
    what: 'select several',
    keywords: 'selection multiple',
    more: 'Draws a box around them. Shift-click adds one more.',
  },
  {
    how: keys.labelOf('group')?.text ?? 'Menu Edit',
    what: 'group into a lane',
    keywords: 'ungroup folder shortcut',
    more: `A lane has a name, one light for everything in it, and an arrow that folds it up. Drag nodes in or out; ${keys.labelOf('ungroup')?.text ?? 'Ungroup in the menu Edit'} dissolves it.`,
  },
  {
    how: 'On a touch screen',
    what: 'hold for a right click',
    keywords: 'phone tablet finger',
    more: 'Two fingers zoom and move the view. To select several, hold one, choose Select more, and tap the others.',
    rare: true,
  },
  {
    how: 'Turn a knob',
    what: 'drag it up or down',
    keywords: 'value parameter default',
    more: 'Hold Shift for fine steps, and double-click to reset it. After a click on a knob, scrolling turns it too.',
    rare: true,
  },
  {
    how: keys.labelOf('undo')?.text ?? 'Menu Edit',
    what: 'undo',
    keywords: 'redo shortcut',
    more: 'Also brings back the rig from before a preset.',
    rare: true,
  },
  {
    how: 'A dimmed node',
    what: 'is not heard',
    keywords: 'silent no sound grey unconnected',
    more: 'No cables lead through it from an input to the output.',
    rare: true,
  },
];

/** The line below the canvas that shows them. */
export function gestureBar(): HTMLElement {
  const bar = el('ul', 'rig-gestures');
  bar.setAttribute('aria-label', 'On the canvas');
  return bar;
}

/** Writes them into that line. */
export function showGestures(bar: HTMLElement, keys: Keys): void {
  bar.replaceChildren();
  for (const { how, what, more, rare } of gestures(keys)) {
    if (rare) continue;
    const item = el('li');
    if (more !== undefined) item.title = more;
    const strong = el('strong');
    strong.textContent = how;
    item.append(strong, what);
    bar.append(item);
  }
}

/** Fills the list in the Help. */
export function describeGestures(list: HTMLElement, keys: Keys): void {
  list.replaceChildren();
  for (const { how, what, more, keywords } of gestures(keys)) {
    const name = el('div', 'setting-name');
    name.textContent = how;
    const text = el('p', 'setting-hint');
    const first = what.charAt(0).toUpperCase() + what.slice(1);
    text.textContent = more === undefined ? `${first}.` : `${first}. ${more}`;
    const topic = el('div', 'setting setting--topic');
    if (keywords !== undefined) topic.dataset.keywords = keywords;
    topic.append(name, text);
    list.append(topic);
  }
}
