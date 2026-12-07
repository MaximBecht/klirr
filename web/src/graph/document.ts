// The stored form of a graph (presets, settings, saved lanes, the clipboard), and reading it
// back. Stored graphs come from files, older versions and other people's clipboards, so
// reading checks everything and repairs what it can instead of failing.

import { configFor, paramsFor, type Catalogue } from './catalogue';
import { endInfo, laneDepth, wouldLoop } from './model';
import { strip } from './ops';
import {
  MAX_LANE_DEPTH,
  MAX_NODES,
  type Cable,
  type ConfigValue,
  type Dir,
  type End,
  type Graph,
  type GraphNode,
  type Lane,
  type LaneJack,
} from './types';

export const DOCUMENT_FORMAT = 'klirr.rig';
export const DOCUMENT_VERSION = 1;

/** A graph as JSON: lists instead of records, so the order is kept. */
export interface GraphDocument {
  format: typeof DOCUMENT_FORMAT;
  version: number;
  nodes: GraphNode[];
  lanes: Lane[];
  cables: Cable[];
}

export function graphToDocument(g: Graph): GraphDocument {
  return {
    format: DOCUMENT_FORMAT,
    version: DOCUMENT_VERSION,
    nodes: Object.values(g.nodes),
    lanes: Object.values(g.lanes),
    cables: Object.values(g.cables),
  };
}

/**
 * Reads a stored graph. Whatever does not fit is dropped or repaired: broken entries, cables
 * to jacks that do not exist, a second cable on a jack, cables that close a loop, lanes nested
 * too deep. Nodes of unknown types are kept (as "missing" nodes) with their cables, so a
 * graph that uses a model file this machine lacks survives a round trip. Never throws.
 */
export function graphFromDocument(raw: unknown, cat: Catalogue): Graph {
  const doc = isObject(raw) ? raw : {};
  return buildGraph(
    cat,
    list(doc.nodes).map(parseNode),
    list(doc.lanes).map(parseLane),
    list(doc.cables).map(parseCable),
  );
}

/** Assembles a valid graph from parsed parts (see `graphFromDocument`). */
export function buildGraph(
  cat: Catalogue,
  rawNodes: readonly (GraphNode | null)[],
  rawLanes: readonly (Lane | null)[],
  rawCables: readonly (Cable | null)[],
): Graph {
  const lanes: Record<string, Lane> = {};
  for (const l of rawLanes) if (l && !(l.id in lanes)) lanes[l.id] = l;
  // Parents must exist, must not loop, and must not nest too deep.
  for (const l of Object.values(lanes)) {
    if (l.parent !== null && !(l.parent in lanes)) lanes[l.id] = { ...l, parent: null };
  }
  const shallow: Graph = { nodes: {}, lanes, cables: {} };
  for (const l of Object.values(lanes)) {
    if (laneDepth(shallow, l.id) > MAX_LANE_DEPTH || loops(lanes, l.id)) {
      lanes[l.id] = { ...l, parent: null };
    }
  }

  const nodes: Record<string, GraphNode> = {};
  for (const n of rawNodes) {
    if (!n || n.id in nodes || n.id in lanes) continue;
    if (Object.keys(nodes).length >= MAX_NODES) break;
    const def = cat.get(n.type);
    const lane = n.lane !== null && n.lane in lanes ? n.lane : null;
    nodes[n.id] = def
      ? { ...n, lane, params: paramsFor(def, n.params), config: configFor(def, n.config) }
      : { ...n, lane };
  }

  let g: Graph = { nodes, lanes, cables: {} };
  const taken = new Set<string>();
  const key = (e: End) => `${e.id}\u0000${e.port}\u0000${e.inner ? 1 : 0}`;
  for (const c of rawCables) {
    if (!c || c.id in g.cables) continue;
    const ends = orient(g, cat, c.from, c.to);
    if (!ends) continue;
    const [from, to] = ends;
    if (taken.has(key(from)) || taken.has(key(to)) || wouldLoop(g, cat, from, to)) continue;
    taken.add(key(from));
    taken.add(key(to));
    g = { ...g, cables: { ...g.cables, [c.id]: { id: c.id, from, to } } };
  }
  return g;
}

/**
 * The ends of a valid cable as source → sink (swapped if stored the other way round), or
 * null. A node of an unknown type accepts any jack: from gives, to takes.
 */
function orient(g: Graph, cat: Catalogue, a: End, b: End): [End, End] | null {
  const info = (e: End, asFrom: boolean) => {
    const n = g.nodes[e.id];
    if (n && !cat.get(n.type)) {
      return e.inner
        ? null
        : ({ role: asFrom ? 'source' : 'sink', kind: 'audio', scope: n.lane } as const);
    }
    return endInfo(g, cat, e);
  };
  const ia = info(a, true);
  const ib = info(b, false);
  if (!ia || !ib || ia.role === ib.role || ia.kind !== ib.kind || ia.scope !== ib.scope) {
    return null;
  }
  return ia.role === 'source' ? [strip(a), strip(b)] : [strip(b), strip(a)];
}

function loops(lanes: Readonly<Record<string, Lane>>, start: string): boolean {
  const seen = new Set<string>();
  for (let id: string | null = start; id !== null; id = lanes[id]?.parent ?? null) {
    if (seen.has(id)) return true;
    seen.add(id);
  }
  return false;
}

// ── Parsing single entries ─────────────────────────────────────────────────────

export function parseNode(raw: unknown): GraphNode | null {
  if (!isObject(raw)) return null;
  const { id, type, lane, x, y } = raw;
  if (!isId(id) || typeof type !== 'string' || !type || type.length > 200) return null;
  return {
    id,
    type,
    lane: isId(lane) ? lane : null,
    x: num(x),
    y: num(y),
    params: numbers(raw.params),
    config: configValues(raw.config),
    bypass: raw.bypass === true,
  };
}

export function parseLane(raw: unknown): Lane | null {
  if (!isObject(raw)) return null;
  const { id, name, parent } = raw;
  if (!isId(id)) return null;
  const jacks: LaneJack[] = [];
  for (const j of list(raw.jacks)) {
    const jack = parseJack(j);
    if (jack && !jacks.some((k) => k.id === jack.id)) jacks.push(jack);
  }
  return {
    id,
    name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : 'Lane',
    parent: isId(parent) ? parent : null,
    collapsed: raw.collapsed === true,
    bypass: raw.bypass === true,
    cutOff: raw.cutOff === true,
    x: num(raw.x),
    y: num(raw.y),
    w: Math.max(40, num(raw.w, 400)),
    h: Math.max(40, num(raw.h, 200)),
    jacks,
  };
}

function parseJack(raw: unknown): LaneJack | null {
  if (!isObject(raw)) return null;
  const { id, dir, label } = raw;
  if (!isId(id) || !isDir(dir)) return null;
  return {
    id,
    dir,
    kind: 'audio',
    channels: raw.channels === 2 ? 2 : 1,
    label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 24) : id,
    ...(raw.auto === true && { auto: true }),
  };
}

export function parseCable(raw: unknown): Cable | null {
  if (!isObject(raw)) return null;
  const from = parseEnd(raw.from);
  const to = parseEnd(raw.to);
  if (!isId(raw.id) || !from || !to) return null;
  return { id: raw.id, from, to };
}

function parseEnd(raw: unknown): End | null {
  if (!isObject(raw) || !isId(raw.id) || !isId(raw.port)) return null;
  return raw.inner === true
    ? { id: raw.id, port: raw.port, inner: true }
    : { id: raw.id, port: raw.port };
}

// ── Small checks ───────────────────────────────────────────────────────────────

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64;
}

function isDir(v: unknown): v is Dir {
  return v === 'in' || v === 'out';
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function numbers(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObject(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'number' && Number.isFinite(x)) out[k] = x;
  }
  return out;
}

function configValues(v: unknown): Record<string, ConfigValue> {
  const out: Record<string, ConfigValue> = {};
  if (!isObject(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) out[k] = x;
    else if (typeof x === 'string' && x.length <= 1000) out[k] = x;
  }
  return out;
}
