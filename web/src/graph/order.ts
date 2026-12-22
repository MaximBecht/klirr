// Execution order: the graph as the engine runs it. Lanes are flattened away (a signal
// through a lane jack is one cable), nodes off every Input → Output path are left out (unless they
// hold sound), and the rest are sorted so each node comes after everything that feeds it. The footswitches of
// lanes become nodes (see footswitch.ts).

import { activeParams, type Catalogue } from './catalogue';
import { signalChannels, withFootswitches } from './footswitch';
import { sourceOf } from './model';
import type { Config, Graph, GraphNode } from './types';

/** A node as the engine gets it. */
export interface FlatNode {
  id: string;
  type: string;
  bypass: boolean;
  config: Config;
  params: Readonly<Record<string, number>>;
}

/** A cable between two node jacks, with every lane jack on its way resolved. */
export interface FlatCable {
  from: { node: string; port: string };
  to: { node: string; port: string };
}

/** The contract with the audio engine (`klirr-graph`): plain JSON. */
export interface FlatGraph {
  nodes: FlatNode[];
  cables: FlatCable[];
}

/** Makes the nodes mono or stereo that go by the signal that comes in (`followsSignal`). */
export function followSignals(g: Graph, cat: Catalogue): Graph {
  const cables = Object.values(g.cables);
  const followers = Object.values(g.nodes).flatMap(({ id, type }) => {
    const key = cat.get(type)?.followsSignal;
    const into = cables.filter((c) => c.to.id === id);
    return key !== undefined && into.length > 0 ? [{ id, key, into }] : [];
  });
  let out = g;
  // One may feed the next: each round gets at least one more right.
  for (let round = 0; round < followers.length; round++) {
    const before = out;
    for (const { id, key, into } of followers) {
      const node = out.nodes[id];
      const now = out;
      const stereo = into.some((c) => signalChannels(now, cat, c) === 2);
      // Plugged into a lane that nothing comes into, it stays as it is.
      const isFed = into.some((c) => now.nodes[sourceOf(now, c.from, cables).id]);
      if (!node || (!stereo && !isFed)) continue;
      if (node.config[key] === stereo) continue;
      const config = { ...node.config, [key]: stereo };
      out = { ...out, nodes: { ...out.nodes, [id]: { ...node, config } } };
    }
    if (out === before) break;
  }
  return out;
}

/**
 * Every node-to-node connection, following signals through lane jacks. Nodes of unknown
 * types ("missing") cut their chain, as an unplugged pedal would.
 */
export function resolveCables(g: Graph, cat: Catalogue): FlatCable[] {
  const known = (id: string) => {
    const n = g.nodes[id];
    return n !== undefined && cat.get(n.type) !== undefined;
  };
  const list = Object.values(g.cables);
  const out: FlatCable[] = [];
  for (const c of list) {
    if (!g.nodes[c.to.id]) continue;
    const src = sourceOf(g, c.from, list);
    if (known(src.id) && known(c.to.id)) {
      out.push({ from: { node: src.id, port: src.port }, to: { node: c.to.id, port: c.to.port } });
    }
  }
  return out;
}

/**
 * Nodes on a path from an Input node, or one that holds sound, to an Output node: the ones that
 * make sound. The others are "unplugged" (shown dimmed, not processed).
 */
export function liveNodes(g: Graph, cat: Catalogue): Set<string> {
  const switched = withFootswitches(g, cat);
  return onPath(switched, cat, resolveCables(switched, cat));
}

function onPath(g: Graph, cat: Catalogue, cables: readonly FlatCable[]): Set<string> {
  const isCat = (id: string, category: string) => {
    const n = g.nodes[id];
    return n !== undefined && cat.get(n.type)?.category === category;
  };
  const walk = (starts: string[], next: Map<string, string[]>) => {
    const seen = new Set(starts);
    const stack = [...starts];
    for (let v = stack.pop(); v !== undefined; v = stack.pop()) {
      for (const w of next.get(v) ?? []) {
        if (!seen.has(w)) {
          seen.add(w);
          stack.push(w);
        }
      }
    }
    return seen;
  };
  const fwd = new Map<string, string[]>();
  const back = new Map<string, string[]>();
  for (const c of cables) {
    push(fwd, c.from.node, c.to.node);
    push(back, c.to.node, c.from.node);
  }
  const ids = Object.keys(g.nodes);
  const fromSources = walk(
    ids.filter((id) => isCat(id, 'input') || holdsSound(g, cat, id)),
    fwd,
  );
  const toOutputs = walk(
    ids.filter((id) => isCat(id, 'output')),
    back,
  );
  return new Set([...fromSources].filter((id) => toOutputs.has(id)));
}

function holdsSound(g: Graph, cat: Catalogue, id: string): boolean {
  return cat.get(g.nodes[id]?.type ?? '')?.holdsSound === true;
}

/**
 * Sorts nodes so that each comes after every node that feeds it. Among nodes that are free
 * to go next, the one further left (then higher up) goes first, so the order is stable and
 * reads like the drawing.
 *
 * A node with an effects loop is fed by the pedals on its loop, which it also feeds, so no
 * order puts it after all of them. Such nodes (and what hangs off them) come last, by
 * position; the engine has to run such a node in two halves, before and after its loop.
 */
export function topoOrder(nodes: readonly GraphNode[], cables: readonly FlatCable[]): GraphNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const next = new Map<string, string[]>();
  for (const c of cables) {
    if (!byId.has(c.from.node) || !byId.has(c.to.node)) continue;
    push(next, c.from.node, c.to.node);
    indeg.set(c.to.node, (indeg.get(c.to.node) ?? 0) + 1);
  }
  const before = (a: GraphNode, b: GraphNode) => a.x - b.x || a.y - b.y || cmp(a.id, b.id);
  const ready = nodes.filter((n) => indeg.get(n.id) === 0);
  const out: GraphNode[] = [];
  while (ready.length > 0) {
    ready.sort(before);
    const n = ready.shift();
    if (!n) break;
    out.push(n);
    for (const w of next.get(n.id) ?? []) {
      const d = (indeg.get(w) ?? 0) - 1;
      indeg.set(w, d);
      const wn = byId.get(w);
      if (d === 0 && wn) ready.push(wn);
    }
  }
  if (out.length < nodes.length) {
    const placed = new Set(out.map((n) => n.id));
    out.push(...nodes.filter((n) => !placed.has(n.id)).sort(before));
  }
  return out;
}

/**
 * The graph as the engine runs it: live nodes, and those that hold sound, in signal order and their
 * cables.
 */
export function flatten(graph: Graph, cat: Catalogue): FlatGraph {
  const g = withFootswitches(graph, cat);
  const cables = resolveCables(g, cat);
  const live = onPath(g, cat, cables);
  for (const id of Object.keys(g.nodes)) if (holdsSound(g, cat, id)) live.add(id);
  const liveCables = cables.filter((c) => live.has(c.from.node) && live.has(c.to.node));
  const nodes = topoOrder(
    Object.values(g.nodes).filter((n) => live.has(n.id)),
    liveCables,
  );
  // Cables in the order of the nodes they feed, so equal graphs flatten to equal output.
  const rank = new Map(nodes.map((n, i) => [n.id, i]));
  const at = (c: FlatCable) => rank.get(c.to.node) ?? 0;
  liveCables.sort((a, b) => at(a) - at(b) || cmp(a.to.port, b.to.port));
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      bypass: n.bypass,
      config: engineConfig(n, cat),
      params: paramsInUse(n, cat),
    })),
    cables: liveCables,
  };
}

/** The node's config without what only the editor needs. */
function engineConfig(n: GraphNode, cat: Catalogue): Config {
  const def = cat.get(n.type);
  const ours = new Set([...Object.keys(def?.fixedConfig ?? {}), ...(def?.editorOnly ?? [])]);
  if (ours.size === 0) return n.config;
  return Object.fromEntries(Object.entries(n.config).filter(([key]) => !ours.has(key)));
}

/** The values of the parameters the node has with its config: the engine knows no others. */
function paramsInUse(n: GraphNode, cat: Catalogue): Record<string, number> {
  const out: Record<string, number> = {};
  const def = cat.get(n.type);
  for (const p of def ? activeParams(def, n.config) : []) {
    out[p.name] = n.params[p.name] ?? p.default;
  }
  return out;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
