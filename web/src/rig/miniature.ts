// A small picture of a rig: its nodes, lanes and cables where they are on the canvas, by colour.

import {
  cableCurve,
  graphBounds,
  isEndHidden,
  isHidden,
  itemRect,
  jackPosition,
  laneRect,
  type Catalogue,
  type Graph,
  type Rect,
} from '../graph';

/** Space around the rig, in its own units. */
const MARGIN = 60;

const svg = (tag: string, attributes: Readonly<Record<string, string | number>>) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) e.setAttribute(name, String(value));
  return e;
};

const box = ({ x, y, w, h }: Rect, className: string) =>
  svg('rect', { x, y, width: w, height: h, rx: 14, class: className });

export function miniature(g: Graph, cat: Catalogue): Element {
  const r = graphBounds(g, cat) ?? { x: 0, y: 0, w: 1, h: 1 };
  const view = [r.x - MARGIN, r.y - MARGIN, r.w + 2 * MARGIN, r.h + 2 * MARGIN];
  const picture = svg('svg', { viewBox: view.join(' '), class: 'mini', 'aria-hidden': 'true' });
  for (const l of Object.values(g.lanes)) {
    if (!isHidden(g, l.id)) picture.append(box(laneRect(l), 'mini-lane'));
  }
  let d = '';
  for (const { from, to } of Object.values(g.cables)) {
    if (isEndHidden(g, from) || isEndHidden(g, to)) continue;
    const [a, b] = [jackPosition(g, cat, from), jackPosition(g, cat, to)];
    if (!a || !b) continue;
    const [p0, p1, p2, p3] = cableCurve(a, b).map((p) => `${p.x} ${p.y}`);
    d += `M${p0} C${p1} ${p2} ${p3}`;
  }
  picture.append(svg('path', { d, class: 'mini-cable' }));
  for (const n of Object.values(g.nodes)) {
    const at = isHidden(g, n.id) ? null : itemRect(g, cat, n.id);
    if (at) picture.append(box(at, `mini-node mini-node--${cat.get(n.type)?.category ?? 'lost'}`));
  }
  return picture;
}
