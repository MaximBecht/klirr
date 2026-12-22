// The rig being edited: the graph with its undo history, what is selected, and every change
// the canvas can make. No DOM; the canvas draws it and calls it.

import {
  activeParams,
  addLaneJack,
  addNode,
  autoLayout,
  boundsOf,
  cableCurve,
  channelsFrom,
  checkCable,
  connect,
  connectAcross,
  copyItems,
  createLane,
  crossings,
  cubicPoint,
  disconnect,
  dropSpareJacks,
  edgesBetween,
  endInfo,
  followSignals,
  groupWithRoom,
  hasFootswitch,
  History,
  isEmptySnippet,
  isHidden,
  itemRect,
  itemsIn,
  JACK_SPACING,
  jackPosition,
  LANE_LEAD,
  laneAt,
  laneContents,
  laneRectFor,
  laneWithin,
  MAX_LANE_DEPTH,
  MAX_NODES,
  MIN_LANE,
  moveIntoLane,
  moveItems,
  NODE_HEADER,
  nodePorts,
  openLane,
  pasteSnippet,
  placeItems,
  randomId,
  removeItems,
  removeLaneJack,
  removeSpareJacks,
  renameLane,
  renameLaneJack,
  sameEnd,
  scopeOf,
  scopeOfEnd,
  setBypass,
  setConfig,
  setCutOff,
  setLaneRect,
  setParam,
  settleLanes,
  signalChannels,
  snap,
  snippetFromRaw,
  snippetFromText,
  snippetToRaw,
  snippetToText,
  switchType,
  ungroupLane,
  type Catalogue,
  type ConfigValue,
  type Crossing,
  type Dir,
  type End,
  type EndInfo,
  type Graph,
  type IdGen,
  type ParamDef,
  type Point,
  type PortSpec,
  type Reconciled,
  type Rect,
  type Refusal,
  type Result,
  type Snippet,
} from '../graph';
import { canBeStereo, canBypass, lookOf, STEREO } from './catalogue';

/** Nodes and lanes, or one cable. */
export interface Selection {
  nodes: ReadonlySet<string>;
  lanes: ReadonlySet<string>;
  cable: string | null;
}

/** Nodes and lanes by id. */
interface Items {
  nodes: string[];
  lanes: string[];
}

/** A jack, of a node or of a lane, as far as it matters for what can be plugged into it. */
type JackSpec = Pick<PortSpec, 'id' | 'dir' | 'kind'>;

/** The jacks of a new lane. */
const NEW_LANE_JACKS: readonly JackSpec[] = [
  { id: 'in', dir: 'in', kind: 'audio' },
  { id: 'out', dir: 'out', kind: 'audio' },
];

/** Length of a cable to a node that is put into another cable. */
const CABLE_GAP = 64;

/** How far a duplicate lands from its original. */
const DUPLICATE_OFFSET = 48;

const NOTHING: Selection = { nodes: new Set(), lanes: new Set(), cable: null };

const REFUSALS: Readonly<Record<Refusal, string>> = {
  'unknown-jack': 'That jack is gone.',
  'same-direction': 'A cable runs from an output to an input.',
  kind: 'These jacks carry different kinds of signal.',
  scope: 'That jack is for the other side of the lane’s edge.',
  taken: 'That jack already holds a cable.',
  loop: 'That would feed the signal back into itself.',
  limit: 'The rig is full.',
  unknown: 'That is not possible here.',
};

export class RigEditor {
  /** Called after every change to the graph or the selection. */
  onChange: () => void = () => undefined;
  /** Called with a sentence for the user: why something was refused, what came out. */
  onMessage: (message: string, isError: boolean) => void = () => undefined;
  /** Changes what comes from outside (the clipboard, a saved lane) to fit this machine. */
  adapt: (graph: Graph) => Graph = (g) => g;

  private readonly history: History;
  private selected: Selection = NOTHING;
  private clip: string | null = null;

  constructor(
    readonly cat: Catalogue,
    graph: Graph,
    private readonly newId: IdGen = randomId,
  ) {
    this.history = new History(graph);
  }

  get graph(): Graph {
    return this.history.current;
  }
  get selection(): Selection {
    return this.selected;
  }
  get canUndo(): boolean {
    return this.history.canUndo;
  }
  get canRedo(): boolean {
    return this.history.canRedo;
  }

  // ── Selection ────────────────────────────────────────────

  /** Selects nodes and lanes. */
  selectItems(ids: Iterable<string>): void {
    const g = this.graph;
    const all = [...ids].filter((id) => !isHidden(g, id));
    this.select({
      nodes: new Set(all.filter((id) => id in g.nodes)),
      lanes: new Set(all.filter((id) => id in g.lanes)),
      cable: null,
    });
  }

  /** The selected nodes and lanes. */
  get selectedItems(): string[] {
    return [...this.selected.nodes, ...this.selected.lanes];
  }

  isSelected(id: string): boolean {
    return this.selected.nodes.has(id) || this.selected.lanes.has(id);
  }

  /** Adds a node or a lane to the selection, or takes it out. */
  toggleItem(id: string): void {
    const items = this.selectedItems;
    this.selectItems(items.includes(id) ? items.filter((i) => i !== id) : [...items, id]);
  }

  selectCable(id: string): void {
    this.select({ ...NOTHING, cable: id });
  }

  /** Selects what was selected before (see `selection`). */
  restoreSelection(selection: Selection): void {
    this.select(selection);
  }

  selectAll(): void {
    this.selectItems([...Object.keys(this.graph.nodes), ...Object.keys(this.graph.lanes)]);
  }

  /** What is selected, without what lies in a lane that is selected too. */
  private topItems(): Items {
    const { nodes, lanes } = this.selected;
    const g = this.graph;
    const top = (id: string) => ![...lanes].some((l) => laneWithin(g, scopeOf(g, id), l));
    return { nodes: [...nodes].filter(top), lanes: [...lanes].filter(top) };
  }

  clearSelection(): void {
    this.select(NOTHING);
  }

  private select(next: Selection): void {
    const now = this.selected;
    const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
      a.size === b.size && [...a].every((id) => b.has(id));
    if (next.cable === now.cable && same(next.nodes, now.nodes) && same(next.lanes, now.lanes)) {
      return;
    }
    this.selected = next;
    this.onChange();
  }

  // ── Nodes ────────────────────────────────────────────────

  /**
   * Adds a node with its corner at `at`, in the lane that is there, and selects it. With a
   * cable selected, the node goes into that cable instead, if it has an input and an output. A
   * new cable in the user's hand, from the jack `plug`, is plugged into the node, which goes
   * where its jack is at `at`. On a stereo cable the node is stereo too, if it can be.
   */
  addNode(type: string, at: Point, plug: End | null = null): string | null {
    const def = this.cat.get(type);
    const config = def && canBeStereo(def) && this.givesStereo(plug) ? { [STEREO]: true } : {};
    const added = this.insert(at, plug, 1, (lane) => {
      const r = addNode(this.graph, this.cat, this.newId, {
        type,
        at: snapped(at),
        lane,
        config,
      });
      return r.ok ? { ...r, nodes: [r.node], lanes: [] } : r;
    });
    return added?.nodes[0] ?? null;
  }

  /** Whether what is added to the cable from `plug`, or else to the selected one, gets stereo. */
  private givesStereo(plug: End | null): boolean {
    const { graph: g, cat } = this;
    if (plug) return endInfo(g, cat, plug)?.role === 'source' && channelsFrom(g, cat, plug) === 2;
    const cable = g.cables[this.selected.cable ?? ''];
    return cable !== undefined && signalChannels(g, cat, cable) === 2;
  }

  /**
   * Whether something with these jacks can go where it would be added: onto the new cable from
   * the jack `plug`, or else into the selected cable, if there is one.
   */
  private fits(jacks: readonly JackSpec[], plug: End | null): boolean {
    const cable = this.graph.cables[this.selected.cable ?? ''];
    const ends = plug ? [plug] : cable ? [cable.from, cable.to] : [];
    return ends.every((end) => {
      const info = endInfo(this.graph, this.cat, end);
      return info !== null && jackFor(jacks, info) !== undefined;
    });
  }

  fitsNode(type: string, plug: End | null): boolean {
    const def = this.cat.get(type);
    const jacks = def?.ports({ ...def.defaultConfig, ...def.newConfig }) ?? [];
    return this.fits(jacks, plug);
  }

  /** Whether a lane fits: a stored one, or a new one. */
  fitsLane(plug: End | null, stored?: object): boolean {
    if (!stored) return this.fits(NEW_LANE_JACKS, plug);
    const lanes = Object.values(snippetFromRaw(stored, this.cat)?.graph.lanes ?? {});
    return this.fits(lanes.find((l) => l.parent === null)?.jacks ?? [], plug);
  }

  /**
   * Whether a node added at `at` could be plugged to the jack `plug`. From a lane's own jack, not
   * on the other side of the lane's edge.
   */
  canReach(plug: End, at: Point): boolean {
    const g = this.graph;
    const info = endInfo(g, this.cat, plug);
    if (!info) return false;
    const { leaves, enters } = edgesBetween(g, info.scope, laneAt(g, at));
    return !leaves.includes(plug.id) && !enters.includes(plug.id);
  }

  /**
   * Puts in what `make` adds to a lane: into the selected cable, or else into the lane at `at`,
   * on the new cable from the jack `plug` if there is one. `count` is how many nodes that is.
   */
  private insert(
    at: Point,
    plug: End | null,
    count: number,
    make: (lane: string | null) => Result<Items>,
  ): Items | null {
    const g = this.graph;
    const cable = g.cables[this.selected.cable ?? ''];
    if (plug) {
      const r = make(laneAt(g, at));
      const [id, ...more] = r.ok ? [...r.nodes, ...r.lanes] : [];
      if (r.ok && id !== undefined && more.length === 0) {
        const graph = this.ontoCable(r.graph, id, plug, at);
        if (graph) return this.add({ ...r, graph });
      }
    } else if (cable) {
      const r = make(endInfo(g, this.cat, cable.from)?.scope ?? null);
      const [id, ...more] = r.ok ? [...r.nodes, ...r.lanes] : [];
      if (r.ok && id !== undefined && more.length === 0) {
        const graph = this.intoCable(r.graph, id, cable.id);
        if (graph) return this.add({ ...r, graph });
      }
    }
    const r = make(laneAt(g, at));
    if (r.ok) return this.add(r);
    this.refuse(r.reason, count);
    return null;
  }

  /** Takes over a graph with new items in it, and selects them. */
  private add({ graph, nodes, lanes }: Items & { graph: Graph }): Items {
    this.arrange(graph);
    this.selectItems([...nodes, ...lanes]);
    return { nodes, lanes };
  }

  private jacksOf(g: Graph, id: string): readonly JackSpec[] {
    const node = g.nodes[id];
    return node ? nodePorts(g, this.cat, node) : (g.lanes[id]?.jacks ?? []);
  }

  /**
   * `g` with a node or a lane on a new cable from the jack `plug`, with the first jack that fits
   * at `at`; null if there is none.
   */
  private ontoCable(g: Graph, id: string, plug: End, at: Point): Graph | null {
    const info = endInfo(g, this.cat, plug);
    const jack = info && jackFor(this.jacksOf(g, id), info);
    if (!jack) return null;
    const end: End = { id, port: jack.id };
    const r = connectAcross(g, this.cat, this.newId, plug, end, { replace: true });
    const now = jackPosition(g, this.cat, end);
    if (!r.ok || !now) return null;
    const to = snapped(at);
    return moveItems(r.graph, [id], [id], to.x - now.x, to.y - now.y);
  }

  /** `g` with a node or a lane in a cable, at its first jacks; null if it does not fit there. */
  private intoCable(g: Graph, id: string, cableId: string): Graph | null {
    const cable = g.cables[cableId];
    const from = cable && endInfo(g, this.cat, cable.from);
    const to = cable && endInfo(g, this.cat, cable.to);
    const jacks = this.jacksOf(g, id);
    const input = from && jackFor(jacks, from);
    const output = to && jackFor(jacks, to);
    const rect = itemRect(g, this.cat, id);
    if (!cable || !input || !output || !rect) return null;
    const a = jackPosition(g, this.cat, cable.from);
    const b = jackPosition(g, this.cat, cable.to);
    if (!a || !b) return null;
    const plug = (into: Graph, from: End, to: End) => connect(into, this.cat, this.newId, from, to);
    const first = plug(disconnect(g, cable.id), cable.from, { id, port: input.id });
    if (!first.ok) return null;
    const second = plug(first.graph, { id, port: output.id }, cable.to);
    if (!second.ok) return null;

    const { w, h } = rect;
    const moveTo = (into: Graph, p: Point) =>
      moveItems(into, [id], [id], p.x - rect.x, p.y - rect.y);
    if (b.x <= a.x) {
      // A cable that runs back, to another row: in its middle.
      const middle = cubicPoint(cableCurve(a, b), 0.5);
      return moveTo(second.graph, snapped({ x: middle.x - w / 2, y: middle.y - h / 2 }));
    }
    // Right after where the cable comes from; what is in the way to the right makes room.
    // An open lane's jacks are further down than a node's.
    const lane = g.lanes[id];
    const lead = lane && !lane.collapsed ? LANE_LEAD : 0;
    const at = snapped({
      x: a.x + CABLE_GAP,
      y: a.y - NODE_HEADER - JACK_SPACING / 2 - lead,
    });
    const shift = snap(Math.max(0, at.x + w + CABLE_GAP - b.x));
    const { nodes, lanes } = itemsIn(g, scopeOf(g, id));
    const beside = [...nodes, ...lanes]
      .map((o) => o.id)
      .filter((o) => {
        const r = itemRect(g, this.cat, o);
        return o !== id && r && r.x > a.x && r.y < at.y + h && r.y + r.h > at.y;
      });
    return moveTo(moveItems(second.graph, beside, beside, shift, 0), at);
  }

  /** Removes what is selected: nodes and lanes with their cables, or the cable. */
  removeSelected(): void {
    const { nodes, lanes, cable } = this.selected;
    if (cable !== null) this.commit(disconnect(this.graph, cable));
    else if (nodes.size + lanes.size > 0) this.commit(removeItems(this.graph, nodes, lanes));
  }

  // ── Moving ───────────────────────────────────────────────

  /**
   * Moves nodes and lanes by (dx, dy) from where they are in `from`; one drag (`key`) is one
   * step. They stay in their lane until `drop`.
   */
  move(from: Graph, ids: Iterable<string>, dx: number, dy: number, key: string): void {
    const items = [...ids];
    const moved = moveItems(from, items, items, dx, dy);
    const nodes = new Map<string, Point>();
    const lanes = new Map<string, Rect>();
    for (const n of Object.values(moved.nodes)) {
      const now = this.graph.nodes[n.id];
      if (now && (now.x !== n.x || now.y !== n.y)) nodes.set(n.id, { x: n.x, y: n.y });
    }
    for (const l of Object.values(moved.lanes)) {
      const now = this.graph.lanes[l.id];
      if (now && (now.x !== l.x || now.y !== l.y)) {
        lanes.set(l.id, { x: l.x, y: l.y, w: now.w, h: now.h });
      }
    }
    if (nodes.size + lanes.size === 0) return;
    // Placed in the graph as it is now: a drag changes nothing but positions.
    this.commit(placeItems(this.graph, nodes, lanes), key);
  }

  /** Moves what is selected a little. It stays in its lane, which grows with it. */
  nudge(dx: number, dy: number): void {
    const items = this.selectedItems;
    if (items.length > 0) this.arrange(moveItems(this.graph, items, items, dx, dy), 'nudge');
  }

  /** The lane that what is selected is dragged from, by the item `lead`. */
  scopeOfDrag(lead: string): string | null {
    const g = this.graph;
    // Held by something inside a lane that moves as a whole, it is the lane that is dragged.
    const lane = this.topItems().lanes.find((l) => laneWithin(g, scopeOf(g, lead), l));
    return scopeOf(g, lane ?? lead);
  }

  /** The lane that what is selected would go into, dropped at `at`; null for the top level. */
  dropTarget(at: Point): string | null {
    const { lanes } = this.selected;
    const own = [...lanes].flatMap((l) => [l, ...laneContents(this.graph, l).lanes]);
    return laneAt(this.graph, at, new Set(own));
  }

  /**
   * Ends a drag (`key`) of what is selected, by the item `lead`, at `at`: it goes into the
   * lane that is there, connected as it was. False if it cannot.
   */
  drop(lead: string, at: Point, key: string): boolean {
    const g = this.graph;
    const { nodes, lanes } = this.topItems();
    const target = this.dropTarget(at);
    if (this.scopeOfDrag(lead) === target) {
      this.arrange(g, key);
      return true;
    }
    const r = moveIntoLane(g, this.cat, this.newId, nodes, lanes, target);
    if (!r.ok) {
      this.refuse(r.reason);
      return false;
    }
    this.arrange(r.graph, key);
    return true;
  }

  // ── Lanes ────────────────────────────────────────────────

  /**
   * Adds a lane at `at` (or in the selected cable), with a jack on either side and a cable
   * right through it. `plug` is as in `addNode`.
   */
  addLane(at: Point, plug: End | null = null): string | null {
    const added = this.insert(at, plug, 0, (parent) => {
      const r = createLane(this.graph, this.newId, {
        name: this.freeLaneName(),
        parent,
        rect: { ...snapped(at), ...MIN_LANE },
      });
      if (!r.ok) return r;
      const input = addLaneJack(r.graph, r.lane, 'in');
      if (!input.ok) return input;
      const output = addLaneJack(input.graph, r.lane, 'out');
      if (!output.ok) return output;
      const through = connect(
        output.graph,
        this.cat,
        this.newId,
        { id: r.lane, port: input.jack, inner: true },
        { id: r.lane, port: output.jack, inner: true },
      );
      return through.ok ? { ...through, nodes: [], lanes: [r.lane] } : through;
    });
    return added?.lanes[0] ?? null;
  }

  /** Packs what is selected into a new lane; its cables run through the lane's jacks. */
  group(): string | null {
    const g = this.graph;
    const { nodes, lanes } = this.topItems();
    const items = [...nodes, ...lanes];
    if (items.length === 0) {
      this.onMessage('Select the nodes to group into a lane first.', true);
      return null;
    }
    if (new Set(items.map((id) => scopeOf(g, id))).size > 1) {
      this.onMessage('Only what is side by side, in the same lane, can be grouped.', true);
      return null;
    }
    const r = groupWithRoom(g, this.cat, this.newId, nodes, lanes, this.freeLaneName());
    if (!r.ok) {
      this.refuse(r.reason);
      return null;
    }
    this.add({ graph: r.graph, nodes: [], lanes: [r.lane] });
    return r.lane;
  }

  /** Dissolves the selected lanes; what was in them stays, connected as it was. */
  ungroup(): void {
    const g = this.graph;
    const { lanes } = this.topItems();
    if (lanes.length === 0) return;
    const inside = lanes.flatMap((l) => {
      const { nodes, lanes: inner } = itemsIn(g, l);
      return [...nodes, ...inner].map((i) => i.id);
    });
    let next = g;
    for (const l of lanes) {
      next = ungroupLane(openLane(next, this.cat, l, true), this.newId, l);
    }
    this.arrange(next);
    this.selectItems(inside);
  }

  /** Opens a lane, or closes it to a small block. */
  toggleLane(lane: string): void {
    const l = this.graph.lanes[lane];
    if (l) this.commit(openLane(this.graph, this.cat, lane, l.collapsed));
  }

  renameLane(lane: string, name: string): void {
    this.commit(renameLane(this.graph, lane, name));
  }

  /** Gives an open lane a size, but room for its contents; one drag (`key`) is one step. */
  resizeLane(lane: string, w: number, h: number, key: string): void {
    const l = this.graph.lanes[lane];
    if (!l || l.collapsed) return;
    const asked = { x: l.x, y: l.y, w: Math.max(0, snap(w)), h: Math.max(0, snap(h)) };
    const rect = laneRectFor(this.graph, this.cat, l, asked);
    if (rect.w !== l.w || rect.h !== l.h) this.commit(setLaneRect(this.graph, lane, rect), key);
  }

  /** Ends a drag (`key`) that may have left lanes too small for their contents. */
  settle(key: string): void {
    this.arrange(this.graph, key);
  }

  addJack(lane: string, dir: Dir): void {
    const r = addLaneJack(this.graph, lane, dir);
    if (r.ok) this.arrange(r.graph);
  }

  /** Removes a lane's jacks that nothing is plugged into. */
  removeSpareJacks(lane: string): void {
    this.commit(removeSpareJacks(this.graph, lane));
  }

  removeJack(lane: string, jack: string): void {
    this.commit(removeLaneJack(this.graph, lane, jack));
  }

  renameJack(lane: string, jack: string, label: string): void {
    const now = this.graph.lanes[lane]?.jacks.find((j) => j.id === jack);
    if (now && now.label !== label) this.commit(renameLaneJack(this.graph, lane, jack, label));
  }

  /** A lane as the lane library stores it. */
  storedLane(lane: string): object {
    return snippetToRaw(copyItems(this.graph, [], [lane]));
  }

  /** Adds a stored lane, like `addNode`; false if there is nothing usable in it. */
  addStoredLane(stored: object, at: Point, plug: End | null = null): boolean {
    const s = snippetFromRaw(stored, this.cat);
    if (!s || isEmptySnippet(s)) return false;
    const snippet = this.adapted(s);
    this.insert(at, plug, Object.keys(s.graph.nodes).length, (lane) =>
      pasteSnippet(this.graph, this.cat, this.newId, snippet, { lane, at: snapped(at) }),
    );
    return true;
  }

  private freeLaneName(): string {
    const taken = new Set(Object.values(this.graph.lanes).map((l) => l.name));
    for (let i = 1; ; i++) {
      const name = i === 1 ? 'Lane' : `Lane ${i}`;
      if (!taken.has(name)) return name;
    }
  }

  // ── Settings ─────────────────────────────────────────────

  /** One turn of a knob is one step: until `seal`. */
  setParam(node: string, name: string, value: number): void {
    this.commit(setParam(this.graph, this.cat, node, name, value), `param:${node}:${name}`);
  }

  /** Ends the step that knob turns or a drag still add to. */
  seal(): void {
    this.history.seal();
  }

  /** Presses the footswitch of a node or a lane. */
  toggleBypass(id: string): void {
    const item = this.graph.nodes[id] ?? this.graph.lanes[id];
    if (item) this.commit(setBypass(this.graph, id, !item.bypass));
  }

  isBypassed(id: string): boolean {
    return (this.graph.nodes[id] ?? this.graph.lanes[id])?.bypass === true;
  }

  /**
   * Which of these nodes and lanes can be bypassed. For an analyzer that means to freeze its
   * picture, which is something else: they count only if there is nothing but analyzers.
   */
  switchable(items: readonly string[]): { ids: string[]; freezes: boolean } {
    const { graph: g, cat } = this;
    const defOf = (id: string) => cat.get(g.nodes[id]?.type ?? '');
    const freezes = (id: string) => defOf(id)?.category === 'analyzer';
    const all = items.filter((id) => {
      const lane = g.lanes[id];
      const def = defOf(id);
      return lane ? hasFootswitch(g, cat, lane) : def !== undefined && canBypass(def);
    });
    const devices = all.filter((id) => !freezes(id));
    return devices.length > 0
      ? { ids: devices, freezes: false }
      : { ids: all, freezes: all.length > 0 };
  }

  /** Bypasses nodes and lanes, or switches them on, as one step. */
  setBypassed(items: readonly string[], bypass: boolean): void {
    this.commit(items.reduce((g, id) => setBypass(g, id, bypass), this.graph));
  }

  /** What a node has knobs for just now. Its switches and menus are not among them. */
  knobsOf(node: string): readonly ParamDef[] {
    const n = this.graph.nodes[node];
    const def = n && this.cat.get(n.type);
    if (!def) return [];
    return activeParams(def, n.config).filter((p) => lookOf(def.key, p).kind === 'knob');
  }

  /** Whether a node has a knob that is not where it is in a new one. */
  canResetKnobs(node: string): boolean {
    return this.withKnobsReset(node) !== this.graph;
  }

  /** Turns a node's knobs back to where they are in a new one, as one step. */
  resetKnobs(node: string): void {
    this.commit(this.withKnobsReset(node));
  }

  private withKnobsReset(node: string): Graph {
    return this.knobsOf(node).reduce(
      (g, p) => setParam(g, this.cat, node, p.name, p.default),
      this.graph,
    );
  }

  /** Whether bypassing a lane cuts off echoes in it, or lets them ring out. */
  setCutOff(lane: string, cutOff: boolean): void {
    this.commit(setCutOff(this.graph, lane, cutOff));
  }

  switchType(node: string, type: string): void {
    this.reconciled(switchType(this.graph, this.cat, node, type));
  }

  setConfig(node: string, key: string, value: ConfigValue): void {
    this.reconciled(setConfig(this.graph, this.cat, node, key, value));
  }

  /** Changes settings and values of a node at once, as one step. */
  assign(
    node: string,
    config: Readonly<Record<string, ConfigValue>>,
    params: Readonly<Record<string, number>> = {},
  ): void {
    let graph = this.graph;
    const detached: Reconciled['detached'] = [];
    for (const [name, value] of Object.entries(params)) {
      graph = setParam(graph, this.cat, node, name, value);
    }
    for (const [key, value] of Object.entries(config)) {
      const r = setConfig(graph, this.cat, node, key, value);
      graph = r.graph;
      detached.push(...r.detached);
    }
    this.reconciled({ graph, detached });
  }

  private reconciled({ graph, detached }: Reconciled): void {
    this.arrange(graph);
    const n = detached.length;
    if (n > 0) {
      this.onMessage(
        n === 1 ? 'One cable came out: its jack is gone.' : `${n} cables came out.`,
        false,
      );
    }
  }

  // ── Cables ───────────────────────────────────────────────

  /**
   * Whether a cable can run between two jacks, whatever is plugged in there now. `pulled` is
   * the cable in the user's hand, if it was plugged in before.
   */
  canConnect(a: End, b: End, pulled: string | null = null): boolean {
    if (sameEnd(a, b)) return false;
    return checkCable(this.without(pulled), this.cat, a, b, { replace: true, across: true }).ok;
  }

  /**
   * The edges of lanes that a cable from the jack `plug` would cross, in the direction of the
   * signal: to the jack `to`, or else to something added at `at`.
   */
  crossingsTo(plug: End, to: End | null, at: Point, pulled: string | null): Crossing[] {
    const { cat } = this;
    let g = this.without(pulled);
    const here = endInfo(g, cat, plug);
    if (!here) return [];
    let there = laneAt(g, at);
    if (to) {
      const check = checkCable(g, cat, plug, to, { replace: true, across: true });
      if (!check.ok) return [];
      there = scopeOfEnd(g, to);
      g = disconnect(g, ...check.replaces.map((c) => c.id));
    }
    return here.role === 'source'
      ? crossings(g, here.scope, there)
      : crossings(g, there, here.scope);
  }

  /** Plugs a cable in, also across the edges of lanes; cables on its jacks come out. */
  connect(a: End, b: End, pulled: string | null = null): boolean {
    const was = pulled === null ? undefined : this.graph.cables[pulled];
    // Put back where it was.
    if (was && [was.from, was.to].every((e) => sameEnd(e, a) || sameEnd(e, b))) return true;
    const r = connectAcross(this.without(pulled), this.cat, this.newId, a, b, { replace: true });
    if (!r.ok) {
      this.refuse(r.reason);
      return false;
    }
    // A lane that got jacks may have to grow.
    if (r.graph.lanes === this.graph.lanes) this.commit(r.graph);
    else this.arrange(r.graph);
    return true;
  }

  disconnect(cable: string): void {
    this.commit(disconnect(this.graph, cable));
  }

  cablesOf(node: string): string[] {
    return Object.values(this.graph.cables)
      .filter((c) => c.from.id === node || c.to.id === node)
      .map((c) => c.id);
  }

  /** Takes every cable out of a node, as one step. What was before and after it is not joined. */
  unplug(node: string): void {
    this.commit(disconnect(this.graph, ...this.cablesOf(node)));
  }

  private without(cable: string | null): Graph {
    return cable === null ? this.graph : disconnect(this.graph, cable);
  }

  // ── The whole rig ────────────────────────────────────────

  tidy(): void {
    const { nodes, lanes } = autoLayout(this.graph, this.cat);
    this.commit(placeItems(this.graph, nodes, lanes));
  }

  /**
   * Replaces the rig (undo brings the old one back). If the rig is still `tried`, that was only
   * tried out: undo then brings back the one from before it.
   */
  replace(graph: Graph, tried: Graph | null = null): void {
    if (tried !== null && tried === this.graph) this.history.undo();
    this.commit(graph);
    this.clearSelection();
  }

  /** Whether the rig is `graph`, or was made from it. */
  isFrom(graph: Graph): boolean {
    return this.history.isPartOf(graph);
  }

  undo(): void {
    if (this.history.undo()) this.changed();
  }

  redo(): void {
    if (this.history.redo()) this.changed();
  }

  // ── Clipboard ────────────────────────────────────────────

  /** What is selected as clipboard text; null if that is no node and no lane. */
  copy(): string | null {
    const s = this.copied();
    if (!s) return null;
    this.clip = snippetToText(s);
    return this.clip;
  }

  /** What was last copied from this rig, for where the clipboard cannot be read. */
  get lastCopy(): string | null {
    return this.clip;
  }

  private copied(): Snippet | null {
    const s = copyItems(this.graph, this.selected.nodes, this.selected.lanes);
    return isEmptySnippet(s) ? null : s;
  }

  /**
   * Pastes clipboard text with its corner at `at`, into the lane that is there; false if it
   * holds no nodes or lanes.
   */
  paste(text: string, at: Point): boolean {
    const s = snippetFromText(text, this.cat);
    if (!s || isEmptySnippet(s)) return false;
    this.place(this.adapted(s), at, laneAt(this.graph, at));
    return true;
  }

  /** Puts a copy of what is selected next to it, in the same lane. */
  duplicate(): void {
    const s = this.copied();
    const { nodes, lanes } = this.topItems();
    const top = [...nodes, ...lanes];
    const r = boundsOf(this.graph, this.cat, top);
    if (!s || !r) return;
    const scopes = new Set(top.map((id) => scopeOf(this.graph, id)));
    const lane = scopes.size === 1 ? ([...scopes][0] ?? null) : null;
    this.place(s, { x: r.x + DUPLICATE_OFFSET, y: r.y + DUPLICATE_OFFSET }, lane);
  }

  private place(s: Snippet, at: Point, lane: string | null): void {
    const r = pasteSnippet(this.graph, this.cat, this.newId, s, { lane, at: snapped(at) });
    if (r.ok) this.add(r);
    else this.refuse(r.reason, Object.keys(s.graph.nodes).length);
  }

  private adapted(s: Snippet): Snippet {
    return { ...s, graph: this.adapt(s.graph) };
  }

  // ── Changes ──────────────────────────────────────────────

  private commit(graph: Graph, key?: string): void {
    const next = followSignals(dropSpareJacks(graph), this.cat);
    if (next === this.graph) return;
    this.history.push(next, key);
    this.changed();
  }

  /** Commits a change after which lanes may be too small for what is in them. */
  private arrange(next: Graph, key?: string): void {
    this.commit(settleLanes(next, this.cat), key);
  }

  private changed(): void {
    const { nodes, lanes, cable } = this.selected;
    const g = this.graph;
    const kept = (ids: ReadonlySet<string>, of: Readonly<Record<string, unknown>>) =>
      new Set([...ids].filter((id) => id in of && !isHidden(g, id)));
    this.selected = {
      nodes: kept(nodes, g.nodes),
      lanes: kept(lanes, g.lanes),
      cable: cable !== null && cable in g.cables ? cable : null,
    };
    this.onChange();
  }

  /** Says why something was not done; `adding` is how many nodes it would have added. */
  refuse(reason: Refusal, adding = 0): void {
    const full = Object.keys(this.graph.nodes).length + adding > MAX_NODES;
    this.onMessage(
      reason === 'limit' && !full ? `Lanes nest at most ${MAX_LANE_DEPTH} deep.` : REFUSALS[reason],
      true,
    );
  }
}

/** The first of `jacks` that can be plugged to the jack `to`. */
function jackFor(jacks: readonly JackSpec[], to: EndInfo): JackSpec | undefined {
  const dir: Dir = to.role === 'source' ? 'in' : 'out';
  return jacks.find((j) => j.dir === dir && j.kind === to.kind);
}

function snapped(p: Point): Point {
  return { x: snap(p.x), y: snap(p.y) };
}
