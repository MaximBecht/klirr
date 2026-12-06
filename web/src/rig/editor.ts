// The rig being edited: the graph with its undo history, what is selected, and every change
// the canvas can make. No DOM; the canvas draws it and calls it.

import {
  addNode,
  autoLayout,
  cableCurve,
  checkCable,
  connect,
  copyItems,
  cubicPoint,
  disconnect,
  History,
  isEmptySnippet,
  JACK_SPACING,
  jackPosition,
  moveItems,
  NODE_HEADER,
  nodePorts,
  nodeSize,
  pasteSnippet,
  placeItems,
  randomId,
  removeItems,
  sameEnd,
  setBypass,
  setConfig,
  setParam,
  snap,
  snippetFromText,
  snippetToText,
  switchType,
  type Catalogue,
  type ConfigValue,
  type End,
  type Graph,
  type IdGen,
  type Point,
  type Reconciled,
  type Refusal,
} from '../graph';

/** Nodes, or one cable. */
export interface Selection {
  nodes: ReadonlySet<string>;
  cable: string | null;
}

/** Length of a cable to a node that is put into another cable. */
const CABLE_GAP = 64;

const NOTHING: Selection = { nodes: new Set(), cable: null };

const REFUSALS: Readonly<Record<Refusal, string>> = {
  'unknown-jack': 'That jack is gone.',
  'same-direction': 'A cable runs from an output to an input.',
  kind: 'These jacks carry different kinds of signal.',
  scope: 'Connect through the lane’s own jacks.',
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

  private readonly history: History;
  private selected: Selection = NOTHING;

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

  selectNodes(ids: Iterable<string>): void {
    this.select({ nodes: new Set(ids), cable: null });
  }

  /** Adds a node to the selection, or takes it out. */
  toggleNode(id: string): void {
    const nodes = new Set(this.selected.nodes);
    if (!nodes.delete(id)) nodes.add(id);
    this.select({ nodes, cable: null });
  }

  selectCable(id: string): void {
    this.select({ nodes: new Set(), cable: id });
  }

  selectAll(): void {
    this.selectNodes(Object.keys(this.graph.nodes));
  }

  clearSelection(): void {
    this.select(NOTHING);
  }

  private select(next: Selection): void {
    const same =
      next.cable === this.selected.cable &&
      next.nodes.size === this.selected.nodes.size &&
      [...next.nodes].every((id) => this.selected.nodes.has(id));
    if (same) return;
    this.selected = next;
    this.onChange();
  }

  // ── Nodes ────────────────────────────────────────────────

  /**
   * Adds a node with its corner at `at` and selects it. With a cable selected, the node goes
   * into that cable instead, if it has an `in` and an `out` jack.
   */
  addNode(type: string, at: Point): string | null {
    const g = this.graph;
    const r = addNode(g, this.cat, this.newId, { type, at: snapped(at) });
    if (!r.ok) {
      this.refuse(r.reason);
      return null;
    }
    const inserted = this.intoCable(r.graph, r.node, this.selected.cable);
    this.commit(inserted ?? r.graph);
    this.selectNodes([r.node]);
    return r.node;
  }

  /** `g` with `node` in a cable, at its first jacks; null if it does not fit there. */
  private intoCable(g: Graph, node: string, cableId: string | null): Graph | null {
    const cable = cableId === null ? undefined : g.cables[cableId];
    const n = g.nodes[node];
    if (!cable || !n) return null;
    const ports = nodePorts(g, this.cat, n);
    const input = ports.find((p) => p.dir === 'in');
    const output = ports.find((p) => p.dir === 'out');
    const a = jackPosition(g, this.cat, cable.from);
    const b = jackPosition(g, this.cat, cable.to);
    if (!input || !output || !a || !b) return null;
    const plug = (into: Graph, from: End, to: End) => connect(into, this.cat, this.newId, from, to);
    const first = plug(disconnect(g, cable.id), cable.from, { id: node, port: input.id });
    if (!first.ok) return null;
    const second = plug(first.graph, { id: node, port: output.id }, cable.to);
    if (!second.ok) return null;

    const { w, h } = nodeSize(g, this.cat, n);
    const at = new Map<string, Point>();
    if (b.x > a.x) {
      // Right after where the cable comes from; what is in the way to the right makes room.
      const { x, y } = snapped({ x: a.x + CABLE_GAP, y: a.y - NODE_HEADER - JACK_SPACING / 2 });
      at.set(node, { x, y });
      const shift = snap(Math.max(0, x + w + CABLE_GAP - b.x));
      for (const o of Object.values(g.nodes)) {
        const beside = o.y < y + h && o.y + nodeSize(g, this.cat, o).h > y;
        if (o.id !== node && o.x > a.x && beside) at.set(o.id, { x: o.x + shift, y: o.y });
      }
    } else {
      // A cable that runs back, to another row: in its middle.
      const middle = cubicPoint(cableCurve(a, b), 0.5);
      at.set(node, snapped({ x: middle.x - w / 2, y: middle.y - h / 2 }));
    }
    return placeItems(second.graph, at);
  }

  /** Removes what is selected: the nodes with their cables, or the cable. */
  removeSelected(): void {
    const { nodes, cable } = this.selected;
    const g = this.graph;
    this.commit(cable === null ? removeItems(g, nodes, []) : disconnect(g, cable));
  }

  /** Moves nodes by (dx, dy) from where they are in `from`; one drag (`key`) is one step. */
  move(from: Graph, ids: Iterable<string>, dx: number, dy: number, key: string): void {
    const at = new Map<string, Point>();
    for (const n of Object.values(moveItems(from, ids, [], dx, dy).nodes)) {
      const now = this.graph.nodes[n.id];
      if (now && (now.x !== n.x || now.y !== n.y)) at.set(n.id, { x: n.x, y: n.y });
    }
    if (at.size === 0) return;
    // Placed in the graph as it is now: a drag changes nothing but positions.
    this.commit(placeItems(this.graph, at), key);
  }

  /** One turn of a knob is one step: until `seal`. */
  setParam(node: string, name: string, value: number): void {
    this.commit(setParam(this.graph, this.cat, node, name, value), `param:${node}:${name}`);
  }

  /** Ends the step that knob turns or a drag still add to. */
  seal(): void {
    this.history.seal();
  }

  toggleBypass(node: string): void {
    const n = this.graph.nodes[node];
    if (n) this.commit(setBypass(this.graph, node, !n.bypass));
  }

  switchType(node: string, type: string): void {
    this.reconciled(switchType(this.graph, this.cat, node, type));
  }

  setConfig(node: string, key: string, value: ConfigValue): void {
    this.reconciled(setConfig(this.graph, this.cat, node, key, value));
  }

  private reconciled({ graph, detached }: Reconciled): void {
    this.commit(graph);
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
    return checkCable(this.without(pulled), this.cat, a, b, { replace: true }).ok;
  }

  /** Plugs a cable in; cables on its jacks come out. */
  connect(a: End, b: End, pulled: string | null = null): boolean {
    const was = pulled === null ? undefined : this.graph.cables[pulled];
    // Put back where it was.
    if (was && [was.from, was.to].every((e) => sameEnd(e, a) || sameEnd(e, b))) return true;
    const r = connect(this.without(pulled), this.cat, this.newId, a, b, { replace: true });
    if (!r.ok) {
      this.refuse(r.reason);
      return false;
    }
    this.commit(r.graph);
    return true;
  }

  disconnect(cable: string): void {
    this.commit(disconnect(this.graph, cable));
  }

  private without(cable: string | null): Graph {
    return cable === null ? this.graph : disconnect(this.graph, cable);
  }

  // ── The whole rig ────────────────────────────────────────

  tidy(): void {
    const { nodes, lanes } = autoLayout(this.graph, this.cat);
    this.commit(placeItems(this.graph, nodes, lanes));
  }

  /** Replaces the rig (undo brings the old one back). */
  replace(graph: Graph): void {
    this.commit(graph);
    this.clearSelection();
  }

  undo(): void {
    if (this.history.undo()) this.changed();
  }

  redo(): void {
    if (this.history.redo()) this.changed();
  }

  // ── Clipboard ────────────────────────────────────────────

  /** The selected nodes as clipboard text; null if none is selected. */
  copy(): string | null {
    const s = copyItems(this.graph, this.selected.nodes, []);
    return isEmptySnippet(s) ? null : snippetToText(s);
  }

  /** Pastes clipboard text with its corner at `at`; false if it holds no nodes. */
  paste(text: string, at: Point): boolean {
    const s = snippetFromText(text, this.cat);
    if (!s || isEmptySnippet(s)) return false;
    const r = pasteSnippet(this.graph, this.cat, this.newId, s, { lane: null, at: snapped(at) });
    if (!r.ok) {
      this.refuse(r.reason);
      return true;
    }
    this.commit(r.graph);
    this.selectNodes(r.nodes);
    return true;
  }

  // ── Changes ──────────────────────────────────────────────

  private commit(next: Graph, key?: string): void {
    if (next === this.graph) return;
    this.history.push(next, key);
    this.changed();
  }

  private changed(): void {
    const { nodes, cable } = this.selected;
    const g = this.graph;
    this.selected = {
      nodes: new Set([...nodes].filter((id) => id in g.nodes)),
      cable: cable !== null && cable in g.cables ? cable : null,
    };
    this.onChange();
  }

  private refuse(reason: Refusal): void {
    this.onMessage(REFUSALS[reason], true);
  }
}

function snapped(p: Point): Point {
  return { x: snap(p.x), y: snap(p.y) };
}
