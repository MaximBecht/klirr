// The icons: line drawings on a grid of 16, shown at that size, in the colour of the text beside
// them. Lines run through the middle of a pixel (.5) where they can, to be sharp. They are for the
// eye only; what a button does is in its text or its `aria-label`.
//
// An icon alone is for what everyone knows: undo, redo, zoom, delete, close, the star of
// a favourite, the pen that edits. Anything else has its name beside it.

const SVG = 'http://www.w3.org/2000/svg';

/** A dot at a point: a knob, or one of the three of "more". */
const dot = (x: number, y: number, r = 0.3) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/** What each is drawn with, as the `d` of one path. */
const PATHS = {
  // Actions
  add: 'M7.5 2.5v10M2.5 7.5h10',
  remove: 'M2.5 7.5h10',
  close: 'M4 4l8 8M12 4l-8 8',
  check: 'M3 8.5l3.5 3.5L13 4.5',
  chevron: 'M4.5 6.5L8 10l3.5-3.5',
  back: 'M9.5 4L5.5 8l4 4',
  undo: 'M5.5 3l-3.5 3.5l3.5 3.5M2 6.5h8a3.5 3.5 0 0 1 0 7H6.5',
  redo: 'M10.5 3l3.5 3.5l-3.5 3.5M14 6.5H6a3.5 3.5 0 0 0 0 7h3.5',
  fit: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3',
  tidy: 'M1.5 6.5h4v3h-4zM10.5 2.5h4v3h-4zM10.5 10.5h4v3h-4zM5.5 8H8M10.5 4H8v8h2.5',
  filter: 'M2 3.5h12l-4.5 5v5l-3-1.5v-3.5z',
  search: 'M2.5 7a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0M10.3 10.3l3.7 3.7',
  bypass: 'M1.5 10.5h2v-7h9v7h2M6.5 8.5h3v4h-3z',
  duplicate: 'M5.5 5.5h8v8h-8zM5.5 10.5h-3v-8h8v3',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M3.8 4.5l.7 9h7l.7-9M6.6 7.5v3M9.4 7.5v3',
  save: 'M2.5 2.5h8.5l2.5 2.5v8.5h-11zM5.5 2.5v3h4v-3M5 13.5v-4.5h6v4.5',
  group: 'M1.5 3.5h13v9h-13zM4.5 6.5h2.5v3h-2.5zM9 6.5h2.5v3H9z',
  ungroup:
    'M1.5 5.5v-2h2M12.5 3.5h2v2M14.5 10.5v2h-2M3.5 12.5h-2v-2M4.5 6.5h2.5v3h-2.5zM9 6.5h2.5v3H9z',
  fold: 'M2.5 8h11M8 1.5v4M6 3.5l2 2l2-2M8 14.5v-4M6 12.5l2-2l2 2',
  unfold: 'M2.5 8h11M8 5.5v-4M6 3.5l2-2l2 2M8 10.5v4M6 12.5l2 2l2-2',
  unplug: 'M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9V7a4.5 4.5 0 0 1-9 0zM8 11.5v3',
  folder: 'M1.5 12.5v-9h4.5l1.5 2h7v7z',
  copy: 'M5.5 3.5h-2v10h9v-10h-2M5.5 1.5h5V5h-5z',
  cut: 'M5.6 5.4l7.9 7.1M5.6 10.6l7.9-7.1M2.4 4.2a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0M2.4 11.8a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0',
  rename: 'M2.5 13.5l.8-3l7.2-7.2l2.2 2.2l-7.2 7.2zM8.9 4.9l2.2 2.2',
  star: 'M8 1.8l1.9 4l4.4.6l-3.2 3l.8 4.4L8 11.7l-3.9 2.1l.8-4.4l-3.2-3l4.4-.6z',
  reset: 'M2.8 8a5.2 5.2 0 1 0 1.6-3.8L2.5 6M2.5 2.5V6H6',
  freeze: 'M5.5 3.5v9M10.5 3.5v9',
  select: 'M2.5 5V2.5H5M7 2.5h2M11 2.5h2.5V5M2.5 7v2M2.5 11v2.5H5M11.5 8.5v6M8.5 11.5h6',
  more: dot(3.5, 8, 0.6) + dot(8, 8, 0.6) + dot(12.5, 8, 0.6),
  // For sound
  play: 'M4.5 3l8 5l-8 5z',
  pause: 'M4 3.5h2.5v9H4zM9.5 3.5H12v9H9.5z',
  stop: 'M4 4h8v8H4z',
  record: 'M4 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  volume: 'M2 6h2.5L8 3v10L4.5 10H2zM10.5 5.7a3.3 3.3 0 0 1 0 4.6M12.4 3.8a6 6 0 0 1 0 8.4',
  mute: 'M2 6h2.5L8 3v10L4.5 10H2zM10.8 6.2l3.6 3.6M14.4 6.2l-3.6 3.6',
  // Panels
  presets: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  library: 'M1.5 2.5h3v11h-3zM4.5 5.5h3v8h-3zM9.4 4.2l2.4-.7l2.7 9.3l-2.4 .7z',
  inspector:
    'M1.5 5H8M12 5h2.5M8 5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M1.5 11H4M8 11h6.5M4 11a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  tuner: 'M1.5 11.5a6.5 6.5 0 0 1 13 0M8 11.5l2-4.8M8 5V3.5M3.4 6.9l1 1M12.6 6.9l-1 1',
  metronome: 'M5.7 1.5h4.6l2.7 13H3zM3.8 10.5h8.4M8 10.5l5-7',
  dockLeft: 'M1.5 2.5h13v11h-13zM5.5 2.5v11',
  dockRight: 'M1.5 2.5h13v11h-13zM10.5 2.5v11',
  popOut: 'M9.5 2.5h4v4M13.5 2.5l-6 6M11.5 9.5v4h-9v-9h4',
  // The pages of the settings and the help
  device: 'M1.5 4.5h13v7h-13zM3.5 8a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0' + dot(9.5, 8) + dot(12, 8),
  latency: 'M2.5 8a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0M8 4.8V8l2.3 1.6',
  workspace: 'M1.5 2.5h13v11h-13zM10.5 2.5v11M1.5 10.5h9',
  keyboard: 'M1.5 4.5h13v7h-13zM5 9.5h6' + [4, 6.7, 9.3, 12].map((x) => dot(x, 7)).join(''),
  gestures: 'M4.5 5.5a3.5 3.5 0 0 1 7 0v5a3.5 3.5 0 0 1-7 0zM8 4.5v2.5',
  bug: 'M5 7.5a3 3 0 0 1 6 0v3a3 3 0 0 1-6 0zM6 5L4.5 3M10 5l1.5-2M5 8.5H2M11 8.5h3M5.3 11.7L3 13.3M10.7 11.7l2.3 1.6',
  info: 'M2.5 8a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0M8 7.3v3.7' + dot(8, 5),
  // What a rig is made of
  pedal: 'M3.5 1.5h9v13h-9zM6.5 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0' + dot(6, 5) + dot(10, 5),
  amp: 'M1.5 3.5h13v9h-13zM1.5 7.5h13' + dot(4.5, 5.5) + dot(8, 5.5) + dot(11.5, 5.5),
  cab: 'M2.5 1.5h11v13h-11zM4.5 8a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0' + dot(8, 8),
  utility: 'M1.5 7.5H6M14.5 3.5h-4L6 7.5l4.5 4h4',
  analyzer: 'M1.5 7.5H4l2-5l3.5 10l2-5h3',
  input: 'M1.5 7.5h8M6.5 4.5l3 3l-3 3M9.5 2.5h4v10h-4',
  output: 'M6.5 7.5h8M11.5 4.5l3 3l-3 3M6.5 2.5h-4v10h4',
  lane: 'M1.5 2.5h13v11h-13zM1.5 5.5h13M4.5 9.5h7' + dot(4.5, 9.5) + dot(11.5, 9.5),
  sample: 'M1.5 6.5v3M4.5 4v8M7.5 6v4M10.5 2.5v11M13.5 6.5v3',
  nam: 'M4.5 4.5h7v7h-7zM6.5 4.5v-3M9.5 4.5v-3M6.5 14.5v-3M9.5 14.5v-3M1.5 6.5h3M1.5 9.5h3M11.5 6.5h3M11.5 9.5h3',
} as const;

export type IconName = keyof typeof PATHS;

/** Filled, as on the buttons of any player. */
const SOLID: ReadonlySet<IconName> = new Set(['play', 'pause', 'stop', 'record']);

export function icon(name: IconName): SVGSVGElement {
  const e = document.createElementNS(SVG, 'svg');
  e.setAttribute('class', `icon icon--${name}${SOLID.has(name) ? ' is-solid' : ''}`);
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  e.append(path);
  return e;
}

/** The icon of a kind of thing that rigs are made of, in the colour of its kind. */
export function kindIcon(name: IconName): SVGSVGElement {
  const e = icon(name);
  e.classList.add('kind-icon', `kind-icon--${name}`);
  return e;
}

/** Gives a button an icon and a text. It may be called often: nothing happens if it has them. */
export function setLabel(button: HTMLElement, name: IconName, text: string): void {
  const has = button.querySelector('.icon')?.classList.contains(`icon--${name}`);
  if (has && button.textContent === text) return;
  button.replaceChildren(icon(name), text);
}

/** Gives a button an icon alone, and a name for those who do not see it. */
export function setIcon(button: HTMLElement, name: IconName, label: string): void {
  if (!button.querySelector(`.icon--${name}`)) button.replaceChildren(icon(name));
  button.setAttribute('aria-label', label);
}

/**
 * Draws the icons of the page as it is written in HTML: before the text of every element with a
 * `data-icon`. The stylesheet keeps their place free until then.
 */
export function drawIcons(root: ParentNode): void {
  for (const e of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = e.dataset.icon;
    if (name === undefined || !isIcon(name)) continue;
    delete e.dataset.icon;
    e.prepend(icon(name));
  }
}

export function isIcon(name: string): name is IconName {
  return name in PATHS;
}
