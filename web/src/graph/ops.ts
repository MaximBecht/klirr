// Changes to a graph. Every operation is pure: it returns a new graph and leaves the old one
// as it was, which is what undo keeps. Operations that can be refused say why.

import { configFor, paramsFor, sanitiseParam, type Catalogue } from './catalogue';
import { cableAt, edgesBetween, endInfo, laneContents, nodePorts, wouldLoop } from './model';
import {
  MAX_NODES,
  type Cable,
  type Config,
  type End,
  type Graph,
  type GraphNode,
  type IdGen,
  type Lane,
  type Point,
} from './types';

/** Why an operation was refused. */
export type Refusal =
  /** The end names no jack of this graph. */
  | 'unknown-jack'
  /** Both ends give signal, or both take it. */
  | 'same-direction'
  /** The jacks carry different kinds of signal. */
  | 'kind'
  /** The ends sit in different lanes, and the cable may not cross their edges. */
  | 'scope'
  /** A jack already holds a cable. */
  | 'taken'
  /** The cable would feed a signal back into itself. */
  | 'loop'
  /** The graph already holds `MAX_NODES` nodes, or lanes nest deeper than allowed. */
  | 'limit'
  /** A node type, node or lane the operation names does not exist. */
  | 'unknown';

export type Result<T = object> = ({ ok: true; graph: Graph } & T) | { ok: false; reason: Refusal };

export function refuse(reason: Refusal): { ok: false; reason: Refusal } {
  return { ok: false, reason };
}

// ── Nodes ──────────────────────────────────────────────────────────────────────

export interface NewNode {
  type: string;
  at: Point;
  lane?: string | null;
  config?: Config;
  params?: Readonly<Record<string, number>>;
}

export function addNode(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  spec: NewNode,
): Result<{ node: string }> {
  const def = cat.get(spec.type);
  if (!def) return refuse('unknown');
  const lane = spec.lane ?? null;
  if (lane !== null && !g.lanes[lane]) return refuse('unknown');
  if (Object.keys(g.nodes).length >= MAX_NODES) return refuse('limit');
  const node: GraphNode = {
    id: newId('n'),
    type: def.key,
    lane,
    x: spec.at.x,
    y: spec.at.y,
    params: paramsFor(def, spec.params),
    config: configFor(def, { ...def.newConfig, ...spec.config }),
    bypass: false,
  };
  return { ok: true, graph: { ...g, nodes: { ...g.nodes, [node.id]: node } }, node: node.id };
}

/** Removes nodes and lanes (with everything inside them) and every cable touching them. */
export function removeItems(g: Graph, nodeIds: Iterable<string>, laneIds: Iterable<string>): Graph {
  const nodes = new Set(nodeIds);
  const lanes = new Set(laneIds);
  for (const l of [...lanes]) {
    if (!g.lanes[l]) continue;
    const inside = laneContents(g, l);
    inside.nodes.forEach((n) => nodes.add(n));
    inside.lanes.forEach((x) => lanes.add(x));
  }
  const gone = (id: string) => nodes.has(id) || lanes.has(id);
  return {
    nodes: omit(g.nodes, nodes),
    lanes: omit(g.lanes, lanes),
    cables: filterRecord(g.cables, (c) => !gone(c.from.id) && !gone(c.to.id)),
  };
}

/**
 * Moves nodes and lanes by (dx, dy). A lane moves with everything inside it; an item inside a
 * lane that also moves is moved once.
 */
export function moveItems(
  g: Graph,
  nodeIds: Iterable<string>,
  laneIds: Iterable<string>,
  dx: number,
  dy: number,
): Graph {
  if (dx === 0 && dy === 0) return g;
  const nodes = new Set(nodeIds);
  const lanes = new Set(laneIds);
  for (const l of [...lanes]) {
    if (!g.lanes[l]) continue;
    const inside = laneContents(g, l);
    inside.nodes.forEach((n) => nodes.add(n));
    inside.lanes.forEach((x) => lanes.add(x));
  }
  return {
    ...g,
    nodes: mapRecord(g.nodes, (n) => (nodes.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
    lanes: mapRecord(g.lanes, (l) => (lanes.has(l.id) ? { ...l, x: l.x + dx, y: l.y + dy } : l)),
  };
}

/** Puts nodes at the given corners and lanes at the given bounds (auto-align's result). */
export function placeItems(
  g: Graph,
  nodes: ReadonlyMap<string, Point>,
  lanes: ReadonlyMap<string, { x: number; y: number; w: number; h: number }> = new Map(),
): Graph {
  return {
    ...g,
    nodes: mapRecord(g.nodes, (n) => {
      const p = nodes.get(n.id);
      return p && (p.x !== n.x || p.y !== n.y) ? { ...n, x: p.x, y: p.y } : n;
    }),
    lanes: mapRecord(g.lanes, (l) => {
      const r = lanes.get(l.id);
      return r ? { ...l, ...r } : l;
    }),
  };
}

export function setParam(
  g: Graph,
  cat: Catalogue,
  nodeId: string,
  name: string,
  value: number,
): Graph {
  const node = g.nodes[nodeId];
  const def = node && cat.get(node.type)?.params.find((p) => p.name === name);
  if (!node || !def) return g;
  const v = sanitiseParam(def, value);
  if (node.params[name] === v) return g;
  return withNode(g, { ...node, params: { ...node.params, [name]: v } });
}

/** Presses the footswitch of a node or a lane. */
export function setBypass(g: Graph, id: string, bypass: boolean): Graph {
  const node = g.nodes[id];
  if (node && node.bypass !== bypass) return withNode(g, { ...node, bypass });
  const lane = g.lanes[id];
  if (lane && lane.bypass !== bypass) return withLane(g, { ...lane, bypass });
  return g;
}

/** The graph after a change of jacks, and the cables that had to come out. */
export interface Reconciled {
  graph: Graph;
  detached: Cable[];
}

/**
 * Changes a node's config. If its jacks change (stereo to mono, fewer inputs), cables on
 * jacks that are gone come out; see `reconcile`.
 */
export function setConfig(
  g: Graph,
  cat: Catalogue,
  nodeId: string,
  key: string,
  value: string | number | boolean,
): Reconciled {
  const node = g.nodes[nodeId];
  const def = node && cat.get(node.type);
  if (!node || !def || !(key in def.defaultConfig)) return { graph: g, detached: [] };
  const config = configFor(def, { ...node.config, [key]: value });
  if (config[key] === node.config[key]) return { graph: g, detached: [] };
  return reconcile(withNode(g, { ...node, config }), cat, nodeId);
}

/**
 * Switches a node to another model (another amp, another pedal). Knobs keep their values
 * where the new model has a knob of the same name; config likewise.
 *
 * A cable stays only on a jack the new model also has: same id, same direction, same kind.
 * Every other cable on the node comes out. Cables are never plugged in by a switch: a jack
 * the old model lacked stays empty.
 */
export function switchType(g: Graph, cat: Catalogue, nodeId: string, type: string): Reconciled {
  const node = g.nodes[nodeId];
  const def = cat.get(type);
  if (!node || !def || node.type === type) return { graph: g, detached: [] };
  const switched: GraphNode = {
    ...node,
    type,
    params: paramsFor(def, node.params),
    config: configFor(def, node.config),
  };
  return reconcile(withNode(g, switched), cat, nodeId);
}

/**
 * Takes out the cables on a node whose jack no longer exists, or no longer matches the
 * cable's direction or kind (after a model switch or a config change).
 */
export function reconcile(g: Graph, cat: Catalogue, nodeId: string): Reconciled {
  const node = g.nodes[nodeId];
  if (!node) return { graph: g, detached: [] };
  const ports = nodePorts(g, cat, node);
  const detached: Cable[] = [];
  for (const c of Object.values(g.cables)) {
    for (const [end, dir] of [
      [c.from, 'out'],
      [c.to, 'in'],
    ] as const) {
      if (end.id !== nodeId) continue;
      const port = ports.find((p) => p.id === end.port);
      const other = endInfo(g, cat, end === c.from ? c.to : c.from);
      if (!port || port.dir !== dir || (other && other.kind !== port.kind)) {
        if (!detached.includes(c)) detached.push(c);
      }
    }
  }
  if (detached.length === 0) return { graph: g, detached };
  const ids = new Set(detached.map((c) => c.id));
  return { graph: { ...g, cables: filterRecord(g.cables, (c) => !ids.has(c.id)) }, detached };
}

// ── Cables ─────────────────────────────────────────────────────────────────────

export interface ConnectOptions {
  /**
   * Plugging into a jack that holds a cable pulls the old cable out first (instead of
   * refusing with `taken`).
   */
  replace?: boolean;
  /**
   * The cable may cross the edges of lanes, through jacks made for it (see `connectAcross`).
   * But not of a lane whose own jack it is plugged into: that is the wrong side of the jack.
   */
  across?: boolean;
}

/**
 * Checks a cable between two jacks, given in either order. On success, says which end
 * gives signal (`from`) and which takes it (`to`), and which cables would come out to make
 * room (with `replace`).
 */
export function checkCable(
  g: Graph,
  cat: Catalogue,
  a: End,
  b: End,
  opts: ConnectOptions = {},
): { ok: true; from: End; to: End; replaces: Cable[] } | { ok: false; reason: Refusal } {
  const ia = endInfo(g, cat, a);
  const ib = endInfo(g, cat, b);
  if (!ia || !ib) return refuse('unknown-jack');
  if (ia.role === ib.role) return refuse('same-direction');
  if (ia.kind !== ib.kind) return refuse('kind');
  if (ia.scope !== ib.scope) {
    const { leaves, enters } = edgesBetween(g, ia.scope, ib.scope);
    const crossed = [...leaves, ...enters];
    // A lane's jacks are for sound.
    const canCross = opts.across && ia.kind === 'audio';
    if (!canCross || crossed.includes(a.id) || crossed.includes(b.id)) return refuse('scope');
  }
  const [from, to] = ia.role === 'source' ? [a, b] : [b, a];
  const replaces = [cableAt(g, from), cableAt(g, to)].filter((c): c is Cable => c !== undefined);
  const unique = [...new Set(replaces)];
  if (unique.length > 0 && !opts.replace) return refuse('taken');
  const without = unique.length > 0 ? disconnect(g, ...unique.map((c) => c.id)) : g;
  if (wouldLoop(without, cat, from, to)) return refuse('loop');
  return { ok: true, from: strip(from), to: strip(to), replaces: unique };
}

/** Plugs a cable between two jacks, given in either order. */
export function connect(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  a: End,
  b: End,
  opts: ConnectOptions = {},
): Result<{ cable: string; replaced: Cable[] }> {
  const check = checkCable(g, cat, a, b, opts);
  if (!check.ok) return check;
  const base = disconnect(g, ...check.replaces.map((c) => c.id));
  const cable: Cable = { id: newId('c'), from: check.from, to: check.to };
  return {
    ok: true,
    graph: { ...base, cables: { ...base.cables, [cable.id]: cable } },
    cable: cable.id,
    replaced: check.replaces,
  };
}

export function disconnect(g: Graph, ...cableIds: string[]): Graph {
  if (!cableIds.some((id) => id in g.cables)) return g;
  const ids = new Set(cableIds);
  return { ...g, cables: filterRecord(g.cables, (c) => !ids.has(c.id)) };
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/** An end with only its defining fields (no `inner: false`, no extra properties). */
export function strip(end: End): End {
  return end.inner ? { id: end.id, port: end.port, inner: true } : { id: end.id, port: end.port };
}

export function withNode(g: Graph, node: GraphNode): Graph {
  return { ...g, nodes: { ...g.nodes, [node.id]: node } };
}

export function withLane(g: Graph, lane: Lane): Graph {
  return { ...g, lanes: { ...g.lanes, [lane.id]: lane } };
}

export function omit<T>(rec: Readonly<Record<string, T>>, ids: ReadonlySet<string>) {
  return filterRecord(rec, (_, id) => !ids.has(id));
}

export function filterRecord<T>(
  rec: Readonly<Record<string, T>>,
  keep: (value: T, id: string) => boolean,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, v] of Object.entries(rec)) if (keep(v, id)) out[id] = v;
  return out;
}

export function mapRecord<T>(rec: Readonly<Record<string, T>>, f: (value: T) => T) {
  const out: Record<string, T> = {};
  for (const [id, v] of Object.entries(rec)) out[id] = f(v);
  return out;
}
