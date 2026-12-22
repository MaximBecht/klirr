// The icons: line drawings on a grid of 24, in the colour of the text beside them. They are for
// the eye only; what a button does is in its text or its `aria-label`.

const SVG = 'http://www.w3.org/2000/svg';

/** What each is drawn with, as the `d` of one path. */
const PATHS = {
  // Actions
  add: 'M12 5v14M5 12h14',
  remove: 'M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  tidy: 'M4 4v16M8 6h12v4H8zM8 14h7v4H8z',
  search: 'M16 16l5 5M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0',
  bypass: 'M12 3v9M6.5 7a8 8 0 1 0 11 0',
  duplicate: 'M9 9h11v11H9zM5 15H4V4h11v1',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
  group: 'M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3M8 8h5v5H8zM11 13v3h5v-5h-3',
  ungroup: 'M4 4h8v8H4zM16 12h4v8h-8v-4',
  fold: 'M4 12h16M12 3v5M9 6l3 3 3-3M12 21v-5M9 18l3-3 3 3',
  unfold: 'M4 12h16M12 9V3M9 5l3-3 3 3M12 15v6M9 19l3 3 3-3',
  unplug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  folder: 'M3 6h6l2 3h10v10H3z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  // Panels
  presets: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  library: 'M5 4v16M9 4v16M13 4.5l5.5 15',
  inspector: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  dockLeft: 'M3 5h18v14H3zM9 5v14',
  dockRight: 'M3 5h18v14H3zM15 5v14',
  popOut: 'M13 4h7v7M20 4l-9 9M18 14v6H4V6h6',
  // What a rig is made of
  pedal: 'M6 3h12v18H6zM9 7h.01M15 7h.01M10 15a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  amp: 'M3 6h18v13H3zM3 11h18M7 8.5h.01M11 8.5h.01M15 8.5h.01',
  cab: 'M4 3h16v18H4zM8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 12h.01',
  utility: 'M4 12h6M10 12l4-6h6M10 12l4 6h6',
  analyzer: 'M3 12h4l3-8 4 16 3-8h4',
  input: 'M3 12h11M10 8l4 4-4 4M14 4h6v16h-6',
  output: 'M10 12h11M17 8l4 4-4 4M10 4H4v16h6',
  lane: 'M3 6h18v12H3zM3 10h18',
  sample: 'M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4',
  nam: 'M12 4v4M12 16v4M4 12h4M16 12h4M8 8h8v8H8z',
} as const;

export type IconName = keyof typeof PATHS;

/** An icon, as large as the text it stands in. */
export function icon(name: IconName): SVGSVGElement {
  const e = document.createElementNS(SVG, 'svg');
  e.setAttribute('class', 'icon');
  e.setAttribute('viewBox', '0 0 24 24');
  e.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  e.append(path);
  return e;
}
