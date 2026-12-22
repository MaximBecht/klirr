// The canvas: draws the rig and turns pointer and keyboard into changes of the editor's.
//
// Node faces are HTML and cables SVG, both in world coordinates inside one element (`world`)
// that pans and zooms as a whole. From the back: the areas of lanes, the cables, the lanes'
// title bars and jacks, the nodes, and the cable in the user's hand.

import {
  bypassedLanes,
  cableAt,
  cableCurve,
  cableNear,
  channelsFrom,
  endInfo,
  graphBounds,
  GRID,
  isEndHidden,
  isHidden,
  itemAt,
  itemRect,
  itemsInRect,
  jackAt,
  jackPosition,
  LANE_HEADER,
  laneContents,
  laneDepth,
  laneJackPosition,
  hasFootswitch,
  liveNodes,
  sameEnd,
  signalChannels,
  snap,
  visibleJacks,
  type Cable,
  type Crossing,
  type End,
  type Graph,
  type Lane,
  type LaneJack,
  type Point,
  type Rect,
  type Size,
} from '../graph';
import { isElement, isField } from '../ui/dom';
import { isMac } from '../ui/keys';
import { el } from '../ui/knob';
import type { Analyzers } from './analyzers';
import type { Cabinets } from './cabinet';
import type { MenuOrigin } from './context-menu';
import type { RigEditor, Selection } from './editor';
import { faceKey, NodeFace } from './face';
import { GatherBar } from './gather';
import { LaneFace, laneKey, type LaneState } from './lane-face';
import type { Loopers } from './looper';
import type { Players } from './player';

/** How far out the user can zoom, or further if the whole rig needs it to fit. */
const MIN_ZOOM = 0.2;
const TINIEST_ZOOM = 0.02;
const MAX_ZOOM = 2;
/** Space left around the rig when it is framed, in pixels; less of it on a narrow screen. */
const FIT_MARGIN = 40;
/** Between what lies on the canvas and the rig (px). */
const CLEARANCE = 24;
/** Below this zoom, no finger can mean a certain knob or button. */
const FAR_ZOOM = 0.35;
/** The dots of the grid are never nearer to each other than this, in pixels. */
const MIN_DOTS = 14;
/** How near a cable's end has to come to a jack to snap to it, in pixels. */
const MAGNET = 30;
/** From here on a node can be read, and its light seen. */
const READABLE_ZOOM = 0.7;
/** How much larger than drawn small things are to click, at most, when the rig is far away. */
const MAX_REACH = 1.8;
/** Pointer travel that makes a press a drag, in pixels. */
const DRAG_START = 4;
/** The same for a finger, which is never quite still. */
const TOUCH_START = 8;
/** A finger that rests this long means the right button, in ms. */
const LONG_PRESS_MS = 500;
/** How near to a cable counts as on it, in pixels. */
const NEAR = 10;
/** How far the plus sign is from the end of the cable, clear of the pointer's arms, in pixels. */
const PLUS_GAP = { x: 13, y: -13 };
/** Radius of a lane's jack that is not there yet. */
const GHOST_R = 9;
const CABLE_COLORS = 5;
/** How long a cable swings after it was plugged in, in seconds. */
const SWING_S = 0.9;

interface CableDrag {
  kind: 'cable';
  start: Point;
  /** The end that stays plugged in. */
  fixed: End;
  /** The cable the user pulled out, or null for a new one. */
  pulled: string | null;
  at: Point;
  target: End | null;
  moved: boolean;
  /** After a click on a jack: the cable follows the pointer until the next click. */
  loose: boolean;
}

type Drag =
  | CableDrag
  | {
      kind: 'pan';
      start: Point;
      pan: Point;
      moved: boolean;
      /** What was pressed, while taps add to the selection. */
      tapped?: string | null;
    }
  /** Two fingers, this far apart at first, that keep hold of a point of the rig between them. */
  | { kind: 'pinch'; spread: number; zoom: number; held: Point }
  | { kind: 'box'; start: Point; end: Point; keep: readonly string[] }
  | { kind: 'resize'; start: Point; lane: string; from: Size; key: string; moved: boolean }
  | {
      kind: 'items';
      start: Point;
      from: Graph;
      /** The node or lane under the pointer, which snaps to the grid; the others keep their distance. */
      lead: string;
      key: string;
      moved: boolean;
      /** Pressed with a key that adds to the selection. */
      adding: boolean;
    };

/** A place in the rig, and what is there. */
export interface Spot {
  at: Point;
  node: string | null;
  cable: string | null;
}

interface CableView {
  group: SVGGElement;
  paths: SVGPathElement[];
  /** When it was plugged in, while it still swings. */
  swingFrom: number | null;
  curve: string;
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

export class RigCanvas {
  readonly element = el('div', 'rig-canvas');
  /**
   * Called to add a node at a point: in the rig, and where that is on the screen. A new cable
   * that the user let go of there waits for it, from the jack `plug`, until `letGo`.
   */
  onAdd: (at: Point, screen: Point, plug: End | null) => void = () => undefined;
  /** Called to show the menu of a lane's jack, at a point of the window. */
  onJack: (lane: string, jack: string, screen: Point, opener: HTMLElement | null) => void = () =>
    undefined;
  /** Called to show the menu of what is selected, at a point of the window. */
  onItems: (screen: Point, origin: MenuOrigin) => void = () => undefined;
  onZoom: (zoom: number) => void = () => undefined;

  private readonly world = el('div', 'rig-world');
  private readonly box = el('div', 'rig-box');
  private readonly cableLayer = svg('svg', 'rig-cables');
  private readonly handLayer = svg('svg', 'rig-cables rig-cables--hand is-hidden');
  private readonly handPaths: SVGPathElement[];
  /** At the end of the cable in the user's hand, where letting go of it adds a node. */
  private readonly plus = svg('g', 'rig-plus');
  /** The jacks that the cable in the user's hand would add to lanes. */
  private readonly ghosts = svg('path', 'rig-ghosts');
  private readonly backLayer = el('div', 'rig-layer');
  private readonly frontLayer = el('div', 'rig-layer');
  private readonly faces = new Map<string, NodeFace>();
  private readonly lanes = new Map<string, LaneFace>();
  private readonly cables = new Map<string, CableView>();
  private drag: Drag | null = null;
  /** The new cable that waits for a node to be added to its end. */
  private waiting: CableDrag | null = null;
  /** Whether the right button, going down, meant something else than to add a node. */
  private rightUsed = false;
  private dragCount = 0;
  /** Where the fingers on the canvas are in the window, in the order they came. */
  private readonly touches = new Map<number, Point>();
  /** A finger that may turn out to rest, by where it came down in the window. */
  private press: { start: Point; timer: ReturnType<typeof setTimeout> } | null = null;
  /** What was selected before the first finger came down. */
  private selectedBefore: Selection | null = null;
  /** Whether taps add to the selection. */
  private gathering = false;
  private readonly gatherBar = new GatherBar(() => {
    this.gather(false);
  });
  /** While the keyboard goes back to a node or a lane from its menu, which selects nothing. */
  private returning = false;
  private pan: Point = { x: 0, y: 0 };
  private zoom = 1;
  private tools: HTMLElement | null = null;
  /** Whether the user has moved the view; until then the rig is kept in frame. */
  private viewTouched = false;
  private drawn = false;
  private swinging = false;
  /** Where the pointer was last, in the rig; null when it is not over the canvas. */
  private pointer: Point | null = null;

  constructor(
    private readonly editor: RigEditor,
    private readonly analyzers: Analyzers,
    private readonly loopers: Loopers,
    private readonly players: Players,
    private readonly cabinets: Cabinets,
  ) {
    this.element.setAttribute('role', 'region');
    this.element.setAttribute('aria-label', 'Rig canvas');
    this.box.hidden = true;
    this.handPaths = cablePaths(this.handLayer);
    for (const name of ['edge', 'core']) {
      const arms = svg('path', `rig-plus-${name}`);
      arms.setAttribute('d', 'M-4 0H4M0 -4V4');
      this.plus.append(arms);
    }
    this.handLayer.append(this.ghosts, this.plus);
    this.world.append(this.backLayer, this.cableLayer, this.frontLayer);
    this.element.append(this.world, this.handLayer, this.box, this.gatherBar.element);
    this.bindPointer();
    this.listenTo(window);
    new ResizeObserver(() => {
      if (!this.viewTouched) this.fit();
    }).observe(this.element);
  }

  // ── View ─────────────────────────────────────────────────

  /** Names what lies on a lower corner of the canvas: the framed rig is not to go below it. */
  keepClear(tools: HTMLElement): void {
    this.tools = tools;
    tools.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private readonly onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const speed = (ev.ctrlKey ? 0.01 : 0.0015) * (ev.deltaMode === 1 ? 20 : 1);
    this.zoomBy(Math.exp(-ev.deltaY * speed), this.local(ev));
  };

  /** What there is to frame, the zoom at which it fits, and the height that it has for that. */
  private frame(): { rect: Rect; zoom: number; height: number } {
    const { clientWidth: w, clientHeight: h } = this.element;
    const rect = graphBounds(this.editor.graph, this.editor.cat) ?? { x: 0, y: 0, w: 1, h: 1 };
    const margin = 2 * Math.min(FIT_MARGIN, w / 20);
    const within = (height: number) => {
      const zoom = Math.min((w - margin) / rect.w, (height - margin) / rect.h);
      return { rect, zoom: clamp(zoom, TINIEST_ZOOM, 1), height };
    };
    const whole = within(h);
    // The rig is in the middle, so it reaches as far to the left as to the right.
    const { offsetWidth, offsetHeight } = this.tools ?? { offsetWidth: 0, offsetHeight: 0 };
    const isBelowTools =
      (w - rect.w * whole.zoom) / 2 < offsetWidth + CLEARANCE &&
      (h - rect.h * whole.zoom) / 2 < offsetHeight + CLEARANCE;
    return isBelowTools ? within(h - offsetHeight) : whole;
  }

  /** Frames the whole rig, at full size if it fits. */
  fit(): void {
    const { clientWidth: w, clientHeight: h } = this.element;
    if (w === 0 || h === 0) return;
    const { rect: r, zoom, height } = this.frame();
    this.zoom = zoom;
    this.pan = {
      x: (w - r.w * this.zoom) / 2 - r.x * this.zoom,
      y: (height - r.h * this.zoom) / 2 - r.y * this.zoom,
    };
    this.viewTouched = false;
    this.applyView();
  }

  /** Frames the rig again if it has outgrown the view, unless the user has moved the view. */
  keepInFrame(): void {
    const r = graphBounds(this.editor.graph, this.editor.cat);
    if (this.viewTouched || !r) return;
    const a = this.toWorld({ x: 0, y: 0 });
    const b = this.toWorld({ x: this.element.clientWidth, y: this.element.clientHeight });
    if (r.x < a.x || r.y < a.y || r.x + r.w > b.x || r.y + r.h > b.y) this.fit();
  }

  /** Brings a node, or the title bar of a lane, into view, near enough to be read. */
  show(id: string): void {
    const { graph: g, cat } = this.editor;
    const r = itemRect(g, cat, id);
    const { clientWidth: w, clientHeight: h } = this.element;
    if (!r || w === 0 || h === 0) return;
    const a = this.toWorld({ x: 0, y: 0 });
    const b = this.toWorld({ x: w, y: h });
    const shown = { w: Math.min(r.w, 400), h: Math.min(r.h, 240) };
    const isIn = r.x >= a.x && r.y >= a.y && r.x + shown.w <= b.x && r.y + shown.h <= b.y;
    if (isIn && this.zoom >= READABLE_ZOOM) return;
    this.zoom = Math.max(this.zoom, READABLE_ZOOM);
    this.pan = {
      x: w / 2 - (r.x + shown.w / 2) * this.zoom,
      y: h / 2 - (r.y + shown.h / 2) * this.zoom,
    };
    this.viewTouched = true;
    this.applyView();
  }

  /** Zooms by `factor`, keeping the point at `at` (from the canvas's corner) where it is. */
  zoomBy(factor: number, at?: Point): void {
    const p = at ?? { x: this.element.clientWidth / 2, y: this.element.clientHeight / 2 };
    this.zoomTo(this.zoom * factor, this.toWorld(p), p);
  }

  /** Zooms, with a point of the rig at a point of the canvas. */
  private zoomTo(zoom: number, held: Point, at: Point): void {
    // Not in again, if it is further out than it could be now that the rig is smaller.
    const min = Math.min(MIN_ZOOM, this.frame().zoom, this.zoom);
    this.zoom = clamp(zoom, min, MAX_ZOOM);
    this.pan = { x: at.x - held.x * this.zoom, y: at.y - held.y * this.zoom };
    this.viewTouched = true;
    this.applyView();
  }

  private applyView(): void {
    const { x, y } = this.pan;
    const t = `translate(${x}px, ${y}px) scale(${this.zoom})`;
    this.world.style.transform = t;
    this.handLayer.style.transform = t;
    const reach = clamp(1 / this.zoom, 1, MAX_REACH);
    this.world.style.setProperty('--reach', reach.toFixed(2));
    this.world.style.setProperty('--hairline', `${Math.max(1, 1 / this.zoom).toFixed(2)}px`);
    this.element.classList.toggle('is-far', this.zoom < FAR_ZOOM);
    let grid = 2 * GRID * this.zoom;
    while (grid < MIN_DOTS) grid *= 2;
    this.element.style.backgroundSize = `${grid}px ${grid}px`;
    this.element.style.backgroundPosition = `${x}px ${y}px`;
    this.onZoom(this.zoom);
  }

  /** A point of the rig, from where it is on the canvas. */
  private toWorld(p: Point): Point {
    return { x: (p.x - this.pan.x) / this.zoom, y: (p.y - this.pan.y) / this.zoom };
  }

  /** Where a pointer event is, from the canvas's corner. */
  private local(e: MouseEvent): Point {
    return this.localOf({ x: e.clientX, y: e.clientY });
  }

  /** A point of the canvas, from where it is in the window. */
  private localOf(p: Point): Point {
    const r = this.element.getBoundingClientRect();
    return { x: p.x - r.left, y: p.y - r.top };
  }

  /** The middle of the view, in the rig. */
  centre(): Point {
    return this.toWorld({ x: this.element.clientWidth / 2, y: this.element.clientHeight / 2 });
  }

  /** What is at a point of the window, for something dropped there; null if it is not here. */
  spotAt(client: Point): Spot | null {
    const r = this.element.getBoundingClientRect();
    const p = { x: client.x - r.left, y: client.y - r.top };
    if (p.x < 0 || p.y < 0 || p.x >= r.width || p.y >= r.height) return null;
    const { graph: g, cat } = this.editor;
    const at = this.toWorld(p);
    const item = itemAt(g, cat, at);
    return {
      at,
      node: item?.kind === 'node' ? item.id : null,
      cable: this.isBackground(at) ? cableNear(g, cat, at, NEAR / this.zoom) : null,
    };
  }

  // ── Drawing ──────────────────────────────────────────────

  /** Brings the canvas up to date with the editor. */
  render(): void {
    const { graph: g, cat, selection } = this.editor;
    const live = liveNodes(g, cat);
    const off = bypassedLanes(g, cat);
    this.analyzers.update(g);
    this.loopers.update(g);
    this.players.update(g);
    this.cabinets.update(g);
    for (const [id, face] of this.faces) {
      const n = g.nodes[id];
      if (n && !isHidden(g, id) && faceKey(g, cat, n) === face.key) continue;
      face.element.remove();
      this.faces.delete(id);
    }
    for (const n of Object.values(g.nodes)) {
      if (isHidden(g, n.id)) continue;
      let face = this.faces.get(n.id);
      if (!face) {
        face = new NodeFace(g, cat, n, {
          picture: (node) => this.analyzers.view(node),
          looper: (node) => this.loopers.view(node),
          player: (node) => this.players.view(node),
          cabinet: (node) => this.cabinets.view(node),
          onParam: (node, name, value) => {
            this.editor.setParam(node, name, value);
          },
          onBypass: (node) => {
            this.editor.toggleBypass(node);
          },
        });
        this.faces.set(n.id, face);
        this.world.append(face.element);
      }
      face.update(n, {
        selected: selection.nodes.has(n.id),
        live: live.has(n.id),
        off: n.lane !== null && off.has(n.lane),
      });
    }
    this.renderLanes(live, off);
    this.renderCables();
    this.renderHand();
    const { length } = this.editor.selectedItems;
    if (this.gathering && length === 0) this.gather(false);
    else if (this.gathering) this.gatherBar.show(length);
    this.drawn = true;
  }

  private renderLanes(live: ReadonlySet<string>, off: ReadonlySet<string>): void {
    const { graph: g, cat, selection } = this.editor;
    for (const [id, face] of this.lanes) {
      const l = g.lanes[id];
      if (l && !isHidden(g, id) && laneKey(l) === face.key) continue;
      face.remove();
      this.lanes.delete(id);
    }
    for (const l of Object.values(g.lanes)) {
      if (isHidden(g, l.id)) continue;
      let face = this.lanes.get(l.id);
      if (!face) {
        face = new LaneFace(l, {
          onToggle: (lane) => {
            this.editor.toggleLane(lane);
          },
          onBypass: (lane) => {
            this.editor.toggleBypass(lane);
          },
        });
        this.lanes.set(l.id, face);
        this.backLayer.append(face.back);
        this.frontLayer.append(face.front);
      }
      const { nodes } = laneContents(g, l.id);
      face.update(l, {
        selected: selection.lanes.has(l.id),
        live: nodes.length === 0 || nodes.some((n) => live.has(n)),
        count: nodes.length,
        depth: laneDepth(g, l.id),
        drop: this.dropOn(l.id),
        stereo: this.stereoJacks(l),
        footswitch: hasFootswitch(g, cat, l),
        off: off.has(l.id),
      });
    }
  }

  /** The jacks of a lane that a stereo signal goes through. */
  private stereoJacks(lane: Lane): ReadonlySet<string> {
    const { graph: g, cat } = this.editor;
    const gives = ({ id, dir }: LaneJack): End =>
      dir === 'in' ? { id: lane.id, port: id, inner: true } : { id: lane.id, port: id };
    const stereo = lane.jacks.filter((j) => channelsFrom(g, cat, gives(j)) === 2);
    return new Set(stereo.map((j) => j.id));
  }

  /** What letting go of the items being dragged would mean for a lane. */
  private dropOn(lane: string): LaneState['drop'] {
    const { drag, pointer } = this;
    if (drag?.kind !== 'items' || !drag.moved || !pointer) return null;
    const from = this.editor.scopeOfDrag(drag.lead);
    const to = this.editor.dropTarget(pointer);
    if (from === to) return null;
    return lane === to ? 'enter' : lane === from ? 'leave' : null;
  }

  private renderCables(): void {
    const inHand = this.drag?.kind === 'cable' && this.drag.moved ? this.drag.pulled : null;
    const { graph: g } = this.editor;
    const shown = Object.values(g.cables).filter(
      (c) => c.id !== inHand && !isEndHidden(g, c.from) && !isEndHidden(g, c.to),
    );
    const ids = new Set(shown.map((c) => c.id));
    for (const [id, view] of this.cables) {
      if (ids.has(id)) continue;
      view.group.remove();
      this.cables.delete(id);
    }
    const plugged = new Map<HTMLElement, { color: number; stereo: boolean }>();
    for (const c of shown) {
      const color = cableColor(c.from);
      let view = this.cables.get(c.id);
      if (!view) {
        const group = svg('g', `rig-cable rig-c${color}`);
        group.dataset.cable = c.id;
        view = { group, paths: cablePaths(group), swingFrom: null, curve: '' };
        this.cables.set(c.id, view);
        this.cableLayer.append(group);
        if (this.drawn) this.swing(view);
      }
      const stereo = signalChannels(g, this.editor.cat, c) === 2;
      view.group.classList.toggle('is-stereo', stereo);
      view.group.classList.toggle('is-selected', this.editor.selection.cable === c.id);
      // A cable that swings is drawn by its animation.
      if (view.swingFrom === null || view.curve === '') this.drawCable(c, view, 0);
      for (const end of [c.from, c.to]) {
        const jack = this.jack(end);
        if (jack) plugged.set(jack, { color, stereo });
      }
    }
    for (const jack of this.allJacks()) {
      const plug = plugged.get(jack);
      const isPlugged = plug !== undefined;
      // Only a plug that goes in now is animated, not every one when the rig is first drawn.
      if (isPlugged !== jack.classList.contains('is-plugged')) {
        jack.classList.toggle('is-new', isPlugged && this.drawn);
      }
      jack.classList.toggle('is-plugged', isPlugged);
      // One plug where a mono cable goes into a stereo jack, or the other way round.
      const isTwin = plug?.stereo === true && jack.classList.contains('rig-jack--stereo');
      jack.classList.toggle('is-twin', isTwin);
      for (let i = 0; i < CABLE_COLORS; i++) jack.classList.toggle(`rig-c${i}`, plug?.color === i);
    }
  }

  private drawCable(c: Cable, view: CableView, swing: number): void {
    const { graph: g, cat } = this.editor;
    const a = jackPosition(g, cat, c.from);
    const b = jackPosition(g, cat, c.to);
    if (!a || !b) return;
    const d = curvePath(a, b, swing);
    if (d === view.curve) return;
    view.curve = d;
    for (const p of view.paths) p.setAttribute('d', d);
  }

  /** Lets a cable that was just plugged in swing until it hangs still. */
  private swing(view: CableView): void {
    if (reducedMotion.matches) return;
    view.swingFrom = performance.now();
    if (this.swinging) return;
    this.swinging = true;
    const frame = (now: number) => {
      let busy = false;
      for (const [id, v] of this.cables) {
        const c = this.editor.graph.cables[id];
        if (v.swingFrom === null || !c) continue;
        const t = Math.max(0, now - v.swingFrom) / 1000;
        const still = t > SWING_S;
        this.drawCable(c, v, still ? 0 : 22 * Math.exp(-5 * t) * Math.sin(20 * t));
        if (still) v.swingFrom = null;
        else busy = true;
      }
      this.swinging = busy;
      if (busy) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** The cable in the user's hand, and the jacks it can go to. */
  private renderHand(): void {
    const held = this.drag?.kind === 'cable' && this.drag.moved ? this.drag : null;
    const drag = held ?? this.waiting;
    this.element.classList.toggle('is-patching', held !== null);
    this.handLayer.classList.toggle('is-hidden', !drag);
    for (const jack of this.allJacks()) jack.classList.remove('is-candidate', 'is-target');
    if (!drag) return;
    const { graph: g, cat } = this.editor;
    const from = jackPosition(g, cat, drag.fixed);
    if (!from) return;
    for (const { end } of held ? visibleJacks(g, cat) : []) {
      if (this.editor.canConnect(drag.fixed, end, drag.pulled)) {
        this.jack(end)?.classList.add('is-candidate');
      }
    }
    this.jack(drag.fixed)?.classList.add('is-target');
    if (drag.target) this.jack(drag.target)?.classList.add('is-target');
    const to = (drag.target && jackPosition(g, cat, drag.target)) ?? drag.at;
    const isSource = endInfo(g, cat, drag.fixed)?.role !== 'sink';
    const adds = drag === this.waiting || this.dropOf(drag) === 'add';
    const crossed =
      drag.target || adds
        ? this.editor.crossingsTo(drag.fixed, drag.target, drag.at, drag.pulled)
        : [];
    const [first, last] = isSource ? [from, to] : [to, from];
    const points = [first, ...this.drawCrossings(crossed), last];
    let d = '';
    for (let i = 0; i + 1 < points.length; i += 2) {
      const [a, b] = points.slice(i, i + 2);
      if (a && b) d += curvePath(a, b, 0);
    }
    const pulled = drag.pulled === null ? undefined : g.cables[drag.pulled];
    const color = cableColor(pulled?.from ?? drag.fixed);
    for (let i = 0; i < CABLE_COLORS; i++) {
      this.handLayer.classList.toggle(`rig-c${i}`, i === color);
    }
    const source = isSource ? drag.fixed : (drag.target ?? pulled?.from);
    const stereo = source !== undefined && channelsFrom(g, cat, source) === 2;
    this.handLayer.classList.toggle('is-stereo', stereo);
    for (const p of this.handPaths) p.setAttribute('d', d);

    this.plus.classList.toggle('is-hidden', !adds);
    const scale = 1 / this.zoom;
    const x = to.x + (isSource ? PLUS_GAP.x : -PLUS_GAP.x) * scale;
    const y = to.y + PLUS_GAP.y * scale;
    this.plus.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
  }

  /**
   * Marks the lane jacks a cable would go through, and draws the ones that would be new. Returns
   * where it enters and leaves each, in turn.
   */
  private drawCrossings(crossed: readonly Crossing[]): Point[] {
    let ghosts = '';
    const points = crossed.flatMap(({ lane: id, dir, jack }) => {
      const lane = this.editor.graph.lanes[id];
      if (!lane) return [];
      const side = lane.jacks.filter((j) => j.dir === dir);
      const row = jack === null ? side.length : side.findIndex((j) => j.id === jack);
      const outer = laneJackPosition(lane, dir, row, false);
      const inner = laneJackPosition(lane, dir, row, true);
      if (jack === null) {
        for (const p of [outer, inner]) {
          ghosts += `M${p.x - GHOST_R} ${p.y}a${GHOST_R} ${GHOST_R} 0 1 0 ${2 * GHOST_R} 0a${GHOST_R} ${GHOST_R} 0 1 0 ${-2 * GHOST_R} 0`;
        }
      } else {
        this.jack({ id, port: jack })?.classList.add('is-target');
        this.jack({ id, port: jack, inner: true })?.classList.add('is-target');
      }
      return dir === 'in' ? [outer, inner] : [inner, outer];
    });
    this.ghosts.setAttribute('d', ghosts);
    return points;
  }

  private jack(end: End): HTMLButtonElement | undefined {
    const lane = this.lanes.get(end.id);
    return (end.inner ? lane?.innerJacks : (lane ?? this.faces.get(end.id))?.jacks)?.get(end.port);
  }

  private *allJacks(): Iterable<HTMLButtonElement> {
    for (const face of this.faces.values()) yield* face.jacks.values();
    for (const lane of this.lanes.values()) {
      yield* lane.jacks.values();
      yield* lane.innerJacks.values();
    }
  }

  // ── Pointer ──────────────────────────────────────────────

  private bindPointer(): void {
    const e = this.element;
    // Before what is under it hears of it: a second finger does not turn a knob.
    e.addEventListener(
      'pointerdown',
      (ev) => {
        if (ev.pointerType !== 'touch' || !(ev.target instanceof Element)) return;
        if (this.gatherBar.element.contains(ev.target)) return;
        if (this.putFinger(ev)) ev.stopPropagation();
      },
      { capture: true },
    );
    e.addEventListener('pointerdown', (ev) => {
      this.onDown(ev);
    });
    e.addEventListener('pointermove', (ev) => {
      this.onMove(ev);
    });
    e.addEventListener('pointerup', (ev) => {
      this.onUp(ev);
    });
    e.addEventListener('pointercancel', (ev) => {
      if (!this.liftFinger(ev)) this.cancelDrag();
    });
    // After a long touch, what the browser makes of it would press what is under the finger,
    // and take the keyboard from the menu.
    e.addEventListener('touchend', (ev) => {
      if (this.rightUsed && ev.cancelable) ev.preventDefault();
    });
    e.addEventListener('pointerleave', () => {
      this.pointer = null;
    });
    e.addEventListener('dblclick', (ev) => {
      if (this.gathering) return;
      if (ev.target instanceof Element && ev.target.closest('button')) return;
      const p = this.toWorld(this.local(ev));
      const lane = this.laneBarAt(p);
      const cable = this.cableOf(ev.target, p);
      if (cable !== null) this.editor.disconnect(cable);
      else if (lane !== null) this.editor.toggleLane(lane);
      else if (this.isBackground(p)) this.onAdd(p, { x: ev.clientX, y: ev.clientY }, null);
    });
    e.addEventListener('contextmenu', (ev) => {
      if (isField(ev.target)) return;
      ev.preventDefault();
      // Some browsers send this for a long touch, too.
      this.endPress();
      if (this.touches.size > 0 && !canRestOn(ev.target)) return;
      this.onRightClick(ev.target, { x: ev.clientX, y: ev.clientY });
    });
    // A jack pressed from the keyboard (or by assistive technology).
    e.addEventListener('click', (ev) => {
      if (ev.detail !== 0) return;
      const end = endOf(ev.target);
      if (end) this.pressJack(end);
    });
    e.addEventListener('wheel', this.onWheel, { passive: false });
    // A node or a lane reached with the Tab key is selected.
    e.addEventListener('focusin', (ev) => {
      const t = ev.target;
      if (!(t instanceof HTMLElement) || !t.matches(`:is(${FOCUSABLE}):focus-visible`)) return;
      const id = itemOf(t);
      if (!this.drag && !this.returning && id !== null) this.editor.selectItems([id]);
    });
    // A knob turn ends where the pointer lets go (`listenTo`), or the keyboard moves on.
    e.addEventListener('focusout', () => {
      this.editor.seal();
    });
    e.addEventListener('animationend', (ev) => {
      if (ev.target instanceof Element) ev.target.closest('.rig-jack')?.classList.remove('is-new');
    });
  }

  /** The lane whose title bar (or, closed, any part) is at `p`. */
  private laneBarAt(p: Point): string | null {
    const { graph: g, cat } = this.editor;
    const item = itemAt(g, cat, p);
    const lane = item?.kind === 'lane' ? g.lanes[item.id] : undefined;
    return lane && (lane.collapsed || p.y < lane.y + LANE_HEADER) ? lane.id : null;
  }

  /** Whether there is nothing at `p`, or only a cable or the inside of an open lane. */
  private isBackground(p: Point): boolean {
    const { graph: g, cat } = this.editor;
    if (itemAt(g, cat, p)?.kind === 'node' || this.laneBarAt(p) !== null) return false;
    return !jackAt(g, cat, p, (2 * NEAR) / this.zoom);
  }

  /** The cable an event is on, or just beside, at `p`. */
  private cableOf(target: EventTarget | null, p: Point): string | null {
    const on = target instanceof Element && target.closest<SVGElement>('.rig-cable');
    if (on && on.dataset.cable !== undefined) return on.dataset.cable;
    const { graph: g, cat } = this.editor;
    return this.isBackground(p) ? cableNear(g, cat, p, NEAR / this.zoom) : null;
  }

  /**
   * Opens the menu of a node, a lane or a lane's jack. On a cable or the empty canvas, that is
   * the one of nodes to add, into the cable or there.
   */
  private onRightClick(target: EventTarget | null, screen: Point): void {
    const { drag } = this;
    if (this.rightUsed) return;
    // A long touch means the right button, and has begun a drag.
    if (drag && 'moved' in drag && drag.moved) return;
    if (drag) this.cancelDrag();
    if (this.openMenuOf(target, screen, false)) return;
    const p = this.toWorld(this.localOf(screen));
    const cable = this.cableOf(target, p);
    if (cable !== null) this.editor.selectCable(cable);
    else if (this.isBackground(p)) this.editor.clearSelection();
    else return;
    this.onAdd(p, screen, null);
  }

  /** Opens the menu of the jack, node or lane that `target` is part of; false if it is none. */
  private openMenuOf(target: EventTarget | null, screen: Point, byKeyboard: boolean): boolean {
    const { editor } = this;
    const end = endOf(target);
    if (end && editor.graph.lanes[end.id]) {
      editor.selectItems([end.id]);
      this.onJack(end.id, end.port, screen, this.jack(end) ?? null);
      return true;
    }
    const id = target instanceof Element ? itemOf(target) : null;
    if (id === null) return false;
    // On one of several that are selected, it is for all of them.
    if (!editor.isSelected(id)) {
      editor.selectItems(this.gathering ? [...editor.selectedItems, id] : [id]);
    }
    this.gather(false);
    this.onItems(screen, {
      byKeyboard,
      back: () => {
        this.returning = true;
        this.itemElement(id)?.focus({ preventScroll: true });
        this.returning = false;
      },
    });
    return true;
  }

  /** What the keyboard reaches of a node or a lane. */
  private itemElement(id: string): HTMLElement | null {
    const node = this.faces.get(id)?.element;
    return node ?? this.lanes.get(id)?.front.querySelector<HTMLElement>('.rig-lane-head') ?? null;
  }

  /** From now on, taps add to the selection, until one on an empty spot. */
  selectMore(): void {
    this.gather(true);
  }

  private gather(on: boolean): void {
    this.gathering = on;
    this.element.classList.toggle('is-gathering', on);
    this.gatherBar.show(on ? this.editor.selectedItems.length : null);
  }

  // ── Fingers ──────────────────────────────────────────────

  /** Notes a finger that comes down. The second one begins to zoom; then there is no more to do. */
  private putFinger(e: PointerEvent): boolean {
    if (e.isPrimary) this.touches.clear(); // the end of a touch may have got lost
    const at = { x: e.clientX, y: e.clientY };
    this.touches.set(e.pointerId, at);
    this.endPress();
    if (this.touches.size > 1) {
      if (this.touches.size === 2) {
        this.cancelDrag();
        // The first one selected what it came down on.
        if (this.selectedBefore) this.editor.restoreSelection(this.selectedBefore);
        this.beginPinch();
      }
      return true;
    }
    this.selectedBefore = this.editor.selection;
    const { target, pointerId } = e;
    if (!canRestOn(target)) return false;
    const timer = setTimeout(() => {
      this.press = null;
      // Whatever it was going to do: turn a knob, press a button, drag.
      this.element.setPointerCapture(pointerId);
      this.onRightClick(target, at);
      this.rightUsed = true;
    }, LONG_PRESS_MS);
    this.press = { start: at, timer };
    return false;
  }

  /** A finger is lifted; whether it was one of two that zoomed. */
  private liftFinger(e: PointerEvent): boolean {
    if (!this.touches.delete(e.pointerId)) return false;
    this.endPress();
    if (this.drag?.kind !== 'pinch') return false;
    const [rest] = this.touches.values();
    this.drag = null;
    if (this.touches.size > 1) this.beginPinch();
    // The one that stays goes on moving the view.
    else if (rest) {
      this.drag = { kind: 'pan', start: this.localOf(rest), pan: this.pan, moved: true };
    }
    return true;
  }

  private endPress(): void {
    clearTimeout(this.press?.timer);
    this.press = null;
  }

  private beginPinch(): void {
    // From the knob, too, that one of them may have begun to turn.
    for (const id of this.touches.keys()) this.element.setPointerCapture(id);
    const { middle, spread } = this.fingers();
    this.drag = { kind: 'pinch', spread, zoom: this.zoom, held: this.toWorld(middle) };
  }

  /** The middle between the first two fingers, and how far apart they are. */
  private fingers(): { middle: Point; spread: number } {
    const [a = { x: 0, y: 0 }, b = a] = this.touches.values();
    return {
      middle: this.localOf({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
      spread: Math.max(1, distance(a, b)),
    };
  }

  // ── Dragging ─────────────────────────────────────────────

  private onDown(e: PointerEvent): void {
    const at = this.local(e);
    this.rightUsed = false;
    const isRight = e.button === 2 || (e.button === 0 && e.ctrlKey && isMac());
    if (this.drag?.kind === 'cable' && this.drag.loose) {
      // The second click of click-to-plug. With the right button, the cable goes away.
      e.preventDefault();
      if (isRight) {
        this.rightUsed = true;
        this.cancelDrag();
        return;
      }
      const drag = { ...this.drag, at: this.toWorld(at), loose: false };
      this.aim(drag);
      this.begin(e, drag);
      return;
    }
    if (this.drag) return;
    if (e.button === 1) {
      e.preventDefault(); // no autoscroll
      this.begin(e, { kind: 'pan', start: at, pan: this.pan, moved: false });
      return;
    }
    if (isRight || e.button !== 0 || !(e.target instanceof Element)) return;
    const adding = e.shiftKey || e.ctrlKey || e.metaKey;

    if (this.gathering) {
      const tapped = itemOf(e.target);
      this.begin(e, { kind: 'pan', start: at, pan: this.pan, moved: false, tapped });
      return;
    }
    const end = endOf(e.target);
    if (end) {
      e.preventDefault();
      this.begin(e, this.pickUp(end, at));
      return;
    }
    const sized = this.editor.graph.lanes[laneOf(e.target.closest('.rig-lane-resize')) ?? ''];
    if (sized) {
      const key = `drag${++this.dragCount}`;
      const from = { w: sized.w, h: sized.h };
      this.begin(e, { kind: 'resize', start: at, lane: sized.id, from, key, moved: false });
      return;
    }
    const id = itemOf(e.target);
    if (id !== null) {
      const onControl = e.target.closest('.knob, button, select') !== null;
      if (adding && !onControl) this.editor.toggleItem(id);
      else if (!this.editor.isSelected(id)) this.editor.selectItems([id]);
      if (onControl || !this.editor.isSelected(id)) return;
      this.begin(e, {
        kind: 'items',
        start: at,
        from: this.editor.graph,
        lead: id,
        key: `drag${++this.dragCount}`,
        moved: false,
        adding,
      });
      return;
    }
    const cable = e.target.closest<SVGElement>('.rig-cable')?.dataset.cable;
    if (cable !== undefined) {
      this.editor.selectCable(cable);
      return;
    }
    if (adding) {
      this.begin(e, { kind: 'box', start: at, end: at, keep: this.editor.selectedItems });
    } else {
      this.begin(e, { kind: 'pan', start: at, pan: this.pan, moved: false });
    }
  }

  private begin(e: PointerEvent, drag: Drag): void {
    this.drag = drag;
    this.element.setPointerCapture(e.pointerId);
  }

  private onMove(e: PointerEvent): void {
    const at = this.local(e);
    this.pointer = this.toWorld(at);
    const finger = { x: e.clientX, y: e.clientY };
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, finger);
    if (this.press && distance(this.press.start, finger) >= TOUCH_START) this.endPress();
    const drag = this.drag;
    if (!drag) return;
    if ('moved' in drag && !drag.moved) {
      if (distance(drag.start, at) < (e.pointerType === 'touch' ? TOUCH_START : DRAG_START)) return;
      drag.moved = true;
      if (drag.kind === 'cable') this.renderCables();
    }
    switch (drag.kind) {
      case 'pan':
        this.pan = { x: drag.pan.x + at.x - drag.start.x, y: drag.pan.y + at.y - drag.start.y };
        this.viewTouched = true;
        this.element.classList.add('is-panning');
        this.applyView();
        break;
      case 'pinch': {
        const { middle, spread } = this.fingers();
        this.zoomTo((drag.zoom * spread) / drag.spread, drag.held, middle);
        break;
      }
      case 'box':
        drag.end = at;
        this.drawBox(rectOf(drag.start, drag.end));
        break;
      case 'resize':
        this.viewTouched = true;
        this.editor.resizeLane(
          drag.lane,
          drag.from.w + (at.x - drag.start.x) / this.zoom,
          drag.from.h + (at.y - drag.start.y) / this.zoom,
          drag.key,
        );
        break;
      case 'items': {
        const lead = drag.from.nodes[drag.lead] ?? drag.from.lanes[drag.lead];
        if (!lead) break;
        this.viewTouched = true;
        const dx = snap(lead.x + (at.x - drag.start.x) / this.zoom) - lead.x;
        const dy = snap(lead.y + (at.y - drag.start.y) / this.zoom) - lead.y;
        this.editor.move(drag.from, this.editor.selectedItems, dx, dy, drag.key);
        // Which lane they would go into depends on the pointer alone.
        const { graph, cat } = this.editor;
        this.renderLanes(liveNodes(graph, cat), bypassedLanes(graph, cat));
        break;
      }
      case 'cable':
        drag.at = this.pointer;
        this.aim(drag);
        this.renderHand();
        break;
    }
  }

  private onUp(e: PointerEvent): void {
    if (this.liftFinger(e)) return;
    const drag = this.drag;
    if (!drag || (drag.kind === 'cable' && drag.loose)) return;
    this.drag = null;
    switch (drag.kind) {
      case 'pan':
        this.element.classList.remove('is-panning');
        if (drag.moved || e.button !== 0) break;
        if (drag.tapped) this.editor.toggleItem(drag.tapped);
        else this.editor.clearSelection();
        break;
      case 'box': {
        this.box.hidden = true;
        const r = rectOf(this.toWorld(drag.start), this.toWorld(drag.end));
        const { nodes, lanes } = itemsInRect(this.editor.graph, this.editor.cat, r);
        this.editor.selectItems([...drag.keep, ...nodes, ...lanes]);
        break;
      }
      case 'resize':
        if (drag.moved) this.editor.settle(drag.key);
        break;
      case 'items':
        if (drag.moved) {
          const at = this.toWorld(this.local(e));
          if (!this.editor.drop(drag.lead, at, drag.key)) this.putBack(drag);
          this.render();
        } else if (!drag.adding) this.editor.selectItems([drag.lead]);
        break;
      case 'cable':
        if (drag.moved) this.dropCable(drag, { x: e.clientX, y: e.clientY });
        else if (drag.pulled !== null) this.editor.selectCable(drag.pulled);
        else this.hold(drag);
        break;
    }
  }

  /** Undoes the moves of a drag. */
  private putBack({ from, key }: { from: Graph; key: string }): void {
    this.editor.move(from, this.editor.selectedItems, 0, 0, key);
  }

  private drawBox(r: Rect): void {
    const s = this.box.style;
    this.box.hidden = false;
    s.transform = `translate(${r.x}px, ${r.y}px)`;
    s.width = `${r.w}px`;
    s.height = `${r.h}px`;
  }

  // ── Patching ─────────────────────────────────────────────

  /** A cable from a jack: the one that is plugged in there, or a new one. */
  private pickUp(end: End, at: Point): CableDrag {
    const cable = cableAt(this.editor.graph, end);
    const fixed = cable ? (sameEnd(cable.from, end) ? cable.to : cable.from) : end;
    return {
      kind: 'cable',
      start: at,
      fixed,
      pulled: cable?.id ?? null,
      at: this.toWorld(at),
      target: null,
      moved: false,
      loose: false,
    };
  }

  /** Leaves a cable hanging from the pointer, until the next click. */
  private hold(drag: CableDrag): void {
    this.drag = { ...drag, loose: true, moved: true };
    this.editor.onMessage('Now click the jack to plug into. Esc to cancel.', false);
    this.renderCables();
    this.renderHand();
  }

  /** A jack was pressed without a pointer: pick a cable up there, or plug it in. */
  private pressJack(end: End): void {
    if (this.drag?.kind === 'cable') {
      this.dropCable({ ...this.drag, target: end });
      return;
    }
    const at = jackPosition(this.editor.graph, this.editor.cat, end);
    if (at) this.hold({ ...this.pickUp(end, { x: 0, y: 0 }), at });
  }

  /** Finds the jack the cable would snap to. */
  private aim(drag: CableDrag): void {
    const { graph: g, cat } = this.editor;
    drag.target = jackAt(g, cat, drag.at, MAGNET / this.zoom, (end) =>
      this.editor.canConnect(drag.fixed, end, drag.pulled),
    );
  }

  /** What letting go of a cable does: plugs it in, takes it out, adds a node, or nothing. */
  private dropOf(drag: CableDrag): End | 'unplug' | 'add' | 'out-of-reach' | null {
    const { graph: g, cat } = this.editor;
    // On a jack it cannot go to, the editor says why, and everything stays as it was.
    const on = drag.target ?? jackAt(g, cat, drag.at, MAGNET / 2 / this.zoom);
    if (on) return sameEnd(on, drag.fixed) ? null : on;
    if (drag.pulled !== null) return 'unplug';
    const empty = itemAt(g, cat, drag.at)?.kind !== 'node' && this.laneBarAt(drag.at) === null;
    if (!empty) return null;
    return this.editor.canReach(drag.fixed, drag.at) ? 'add' : 'out-of-reach';
  }

  /** `screen` is where that is in the window, if it was with a pointer. */
  private dropCable(drag: CableDrag, screen?: Point): void {
    this.drag = null;
    const drop = this.dropOf(drag);
    if (drop === 'unplug') {
      if (drag.pulled !== null) this.editor.disconnect(drag.pulled);
    } else if (drop === 'add') {
      if (screen) {
        this.waiting = drag;
        this.onAdd(drag.at, screen, drag.fixed);
      }
    } else if (drop === 'out-of-reach') {
      this.editor.refuse('scope');
    } else if (drop) {
      this.editor.connect(drag.fixed, drop, drag.pulled);
    }
    this.render();
  }

  /** Drops the cable that waits for a node. */
  letGo(): void {
    if (!this.waiting) return;
    this.waiting = null;
    this.renderHand();
  }

  private cancelDrag(): void {
    const drag = this.drag;
    this.drag = null;
    this.box.hidden = true;
    this.element.classList.remove('is-panning');
    if (drag?.kind === 'items' && drag.moved) this.putBack(drag);
    if (drag?.kind === 'resize' && drag.moved) {
      this.editor.resizeLane(drag.lane, drag.from.w, drag.from.h, drag.key);
    }
    this.render();
  }

  // ── Keyboard and clipboard ───────────────────────────────

  /** Hears the keys and the clipboard of a window: this one, or that of a panel. */
  listenTo(view: Window): void {
    const { document } = view;
    const elsewhere = (target: EventTarget | null) => isField(target) || isPanelOpen(document);
    view.addEventListener('pointerup', () => {
      this.editor.seal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        // Never the browser's, which would open its search: not from a field either, where the
        // key means nothing else.
        e.preventDefault();
        if (isPanelOpen(document)) return;
        // What was typed into the field counts, before the field goes.
        if (isField(e.target)) e.target.blur();
        if (e.shiftKey) this.editor.ungroup();
        else this.editor.group();
        return;
      }
      if (elsewhere(e.target)) return;
      // In the library, keys are its own, but what it did to the rig can be undone from there. The
      // tuner and the metronome have nothing to do with the rig at all.
      const isUndo = (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key);
      if (hasOwnKeys(e.target) && !isUndo) return;
      if (this.onKey(e)) e.preventDefault();
    });
    const copy = (e: ClipboardEvent) => {
      if (elsewhere(e.target) || hasOwnKeys(e.target)) return false;
      const text = this.editor.copy();
      if (text === null || !e.clipboardData) return false;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      return true;
    };
    document.addEventListener('copy', copy);
    document.addEventListener('cut', (e) => {
      if (copy(e)) this.editor.removeSelected();
    });
    document.addEventListener('paste', (e) => {
      if (elsewhere(e.target) || hasOwnKeys(e.target)) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (this.editor.paste(text, this.pointer ?? this.centre())) e.preventDefault();
    });
  }

  /** Whether the key meant something here. */
  private onKey(e: KeyboardEvent): boolean {
    const editor = this.editor;
    if (e.ctrlKey || e.metaKey) {
      switch (e.key.toLowerCase()) {
        case 'z':
          if (e.shiftKey) editor.redo();
          else editor.undo();
          return true;
        case 'y':
          editor.redo();
          return true;
        case 'a':
          editor.selectAll();
          return true;
      }
      return false;
    }
    switch (e.key) {
      case 'Escape':
        if (this.drag) this.cancelDrag();
        else if (this.gathering) this.gather(false);
        else editor.clearSelection();
        return true;
      case 'Delete':
      case 'Backspace':
        editor.removeSelected();
        return true;
      case 'ContextMenu':
        return this.onMenuKey(e.target);
      case 'F10':
        return e.shiftKey && this.onMenuKey(e.target);
    }
    const step = ARROWS[e.key];
    if (!step || !isElement(e.target) || !e.target.matches(FOCUSABLE)) return false;
    const by = GRID * (e.shiftKey ? 4 : 1);
    editor.nudge(step.x * by, step.y * by);
    return true;
  }

  /** Opens the menu of what has the keyboard, or, if nothing on the page has, of the selection. */
  private onMenuKey(target: EventTarget | null): boolean {
    const [id] = this.editor.selectedItems;
    const none = target === document.body && id !== undefined ? this.itemElement(id) : null;
    const on = none ?? target;
    if (!isElement(on) || !this.element.contains(on)) return false;
    const r = (on.querySelector('.rig-head') ?? on).getBoundingClientRect();
    return this.openMenuOf(on, { x: r.left + Math.min(12, r.width / 2), y: r.bottom }, true);
  }
}

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

// ── Helpers ────────────────────────────────────────────────

/** Whether an element is in a panel with keys of its own, beside the rig or in another window. */
function hasOwnKeys(target: EventTarget | null): boolean {
  return (
    isElement(target) &&
    target.closest(
      ':is([data-panel="library"], [data-panel="tuner"], [data-panel="metronome"])',
    ) !== null
  );
}

/**
 * Whether a finger that rests there means the right button. Fields have the browser's own menu,
 * and the footswitch of a looper is held down for as long as one likes.
 */
function canRestOn(target: EventTarget | null): boolean {
  return !isField(target) && !(target instanceof Element && target.closest('.rig-loop-pedal'));
}

/** Whether something lies over the page, such as the presets. */
function isPanelOpen(document: Document): boolean {
  return document.querySelector(':popover-open') !== null;
}

/** Nodes and lanes as the keyboard reaches them. */
const FOCUSABLE = '.rig-node, .rig-lane-head';

/** The lane an element is part of. */
function laneOf(e: Element | null): string | undefined {
  return e?.closest<HTMLElement>('.rig-lane-front')?.dataset.lane;
}

/** The node an element is on, or the lane whose title bar (or, closed, any part) it is on. */
function itemOf(e: Element): string | null {
  const node = e.closest<HTMLElement>('.rig-node')?.dataset.node;
  return node ?? laneOf(e.closest('.rig-lane-head, .rig-lane-front.is-closed')) ?? null;
}

/** The jack an event is on. */
function endOf(target: EventTarget | null): End | null {
  if (!(target instanceof Element)) return null;
  const jack = target.closest<HTMLElement>('.rig-jack');
  const port = jack?.dataset.port;
  const id = jack?.closest<HTMLElement>('.rig-node')?.dataset.node ?? laneOf(jack);
  if (!jack || port === undefined || id === undefined) return null;
  return jack.dataset.inner === undefined ? { id, port } : { id, port, inner: true };
}

function rectOf(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function svg<K extends 'svg' | 'g' | 'path'>(tag: K, className: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  e.setAttribute('class', className);
  return e;
}

/** A cable's strokes, from the bottom up; the first is wide and unseen, to be clicked. */
function cablePaths(parent: SVGElement): SVGPathElement[] {
  const paths = ['hit', 'edge', 'core', 'shine'].map((name) => svg('path', `rig-cable-${name}`));
  parent.append(...paths);
  return paths;
}

function curvePath(a: Point, b: Point, swing: number): string {
  const [p0, p1, p2, p3] = cableCurve(a, b);
  const at = (p: Point, dy = 0) => `${p.x.toFixed(1)} ${(p.y + dy).toFixed(1)}`;
  return `M${at(p0)} C${at(p1, swing)} ${at(p2, swing)} ${at(p3)}`;
}

/** Follows from the jack the signal comes from, so a cable keeps its colour when re-plugged. */
function cableColor(from: End): number {
  let h = 7;
  for (const ch of `${from.id}/${from.port}`) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % CABLE_COLORS;
}
