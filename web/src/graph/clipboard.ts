// Copy and paste of nodes and lanes, within a graph and between graphs (other presets, other
// tabs, saved lanes). A snippet holds the copied items, everything inside copied lanes, and
// the cables that run wholly between them; cables to anything left behind are not copied.

import type { Catalogue } from './catalogue';
import { buildGraph, isObject, list, parseCable, parseLane, parseNode } from './document';
import { laneContents, laneDepth, laneHeight } from './model';
import { refuse, type Result } from './ops';
import { MAX_LANE_DEPTH, MAX_NODES, type End, type Graph, type IdGen, type Point } from './types';

export const SNIPPET_FORMAT = 'klirr.rig-snippet';
export const SNIPPET_VERSION = 1;

/**
 * Copied items as a small graph of their own: the copied items sit at its top level, with
 * their top-left corner at (0, 0).
 */
export interface Snippet {
  format: typeof SNIPPET_FORMAT;
  version: number;
  graph: Graph;
}

export function isEmptySnippet(s: Snippet): boolean {
  return Object.keys(s.graph.nodes).length === 0 && Object.keys(s.graph.lanes).length === 0;
}

/** Copies nodes and lanes (with their contents) and the cables wholly between them. */
export function copyItems(g: Graph, nodeIds: Iterable<string>, laneIds: Iterable<string>): Snippet {
  const nodes = new Set([...nodeIds].filter((id) => g.nodes[id]));
  const lanes = new Set([...laneIds].filter((id) => g.lanes[id]));
  for (const l of [...lanes]) {
    const inside = laneContents(g, l);
    inside.nodes.forEach((n) => nodes.add(n));
    inside.lanes.forEach((x) => lanes.add(x));
  }
  // Items whose container is not copied become the snippet's top level.
  const root = (scope: string | null) => (scope !== null && lanes.has(scope) ? scope : null);
  const tops = [
    ...[...nodes].flatMap((id) => {
      const n = g.nodes[id];
      return n && root(n.lane) === null ? [{ x: n.x, y: n.y }] : [];
    }),
    ...[...lanes].flatMap((id) => {
      const l = g.lanes[id];
      return l && root(l.parent) === null ? [{ x: l.x, y: l.y }] : [];
    }),
  ];
  const ox = Math.min(...tops.map((p) => p.x));
  const oy = Math.min(...tops.map((p) => p.y));
  const dx = Number.isFinite(ox) ? -ox : 0;
  const dy = Number.isFinite(oy) ? -oy : 0;

  const owned = (e: End) => nodes.has(e.id) || lanes.has(e.id);
  const graph: Graph = {
    nodes: Object.fromEntries(
      [...nodes].flatMap((id) => {
        const n = g.nodes[id];
        return n ? [[id, { ...n, lane: root(n.lane), x: n.x + dx, y: n.y + dy }]] : [];
      }),
    ),
    lanes: Object.fromEntries(
      [...lanes].flatMap((id) => {
        const l = g.lanes[id];
        return l ? [[id, { ...l, parent: root(l.parent), x: l.x + dx, y: l.y + dy }]] : [];
      }),
    ),
    cables: Object.fromEntries(
      Object.values(g.cables)
        .filter((c) => owned(c.from) && owned(c.to))
        .map((c) => [c.id, c]),
    ),
  };
  return { format: SNIPPET_FORMAT, version: SNIPPET_VERSION, graph };
}

export interface PasteOptions {
  /** The lane to paste into; null for the top level. */
  lane: string | null;
  /** Where the snippet's top-left corner goes. */
  at: Point;
}

/**
 * Pastes a snippet with fresh ids. The pasted items sit next to each other as they were
 * copied, with the same cables between them; nothing is plugged into the rest of the graph.
 * Returns the ids of the pasted top-level items (to select them).
 */
export function pasteSnippet(
  g: Graph,
  cat: Catalogue,
  newId: IdGen,
  snippet: Snippet,
  opts: PasteOptions,
): Result<{ nodes: string[]; lanes: string[] }> {
  const s = snippet.graph;
  if (opts.lane !== null && !g.lanes[opts.lane]) return refuse('unknown');
  if (Object.keys(g.nodes).length + Object.keys(s.nodes).length > MAX_NODES) {
    return refuse('limit');
  }
  const tallest = Math.max(
    0,
    ...Object.values(s.lanes)
      .filter((l) => l.parent === null)
      .map((l) => 1 + laneHeight(s, l.id)),
  );
  if (laneDepth(g, opts.lane) + tallest > MAX_LANE_DEPTH) return refuse('limit');

  const ids = new Map<string, string>();
  for (const id of Object.keys(s.nodes)) ids.set(id, newId('n'));
  for (const id of Object.keys(s.lanes)) ids.set(id, newId('l'));
  const map = (id: string) => ids.get(id) ?? id;
  const scope = (id: string | null) => (id === null ? opts.lane : map(id));
  const end = (e: End): End => ({ ...e, id: map(e.id) });

  const nodes = Object.values(s.nodes).map((n) => ({
    ...n,
    id: map(n.id),
    lane: scope(n.lane),
    x: n.x + opts.at.x,
    y: n.y + opts.at.y,
  }));
  const lanes = Object.values(s.lanes).map((l) => ({
    ...l,
    id: map(l.id),
    parent: scope(l.parent),
    x: l.x + opts.at.x,
    y: l.y + opts.at.y,
  }));
  const cables = Object.values(s.cables).map((c) => ({
    id: newId('c'),
    from: end(c.from),
    to: end(c.to),
  }));

  // Check the pasted part on its own (it may come from anywhere), then add it.
  const part = buildGraph(
    cat,
    [...Object.values(g.nodes), ...nodes],
    [...Object.values(g.lanes), ...lanes],
    cables,
  );
  const added: Graph = {
    nodes: {
      ...g.nodes,
      ...pick(
        part.nodes,
        nodes.map((n) => n.id),
      ),
    },
    lanes: {
      ...g.lanes,
      ...pick(
        part.lanes,
        lanes.map((l) => l.id),
      ),
    },
    cables: {
      ...g.cables,
      ...pick(
        part.cables,
        cables.map((c) => c.id),
      ),
    },
  };
  const top = (parent: string | null) => parent === opts.lane;
  return {
    ok: true,
    graph: added,
    nodes: nodes.filter((n) => top(n.lane)).map((n) => n.id),
    lanes: lanes.filter((l) => top(l.parent)).map((l) => l.id),
  };
}

function pick<T>(rec: Readonly<Record<string, T>>, ids: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const id of ids) {
    const v = rec[id];
    if (v !== undefined) out[id] = v;
  }
  return out;
}

// ── Text form (the system clipboard) ───────────────────────────────────────────

export function snippetToText(s: Snippet): string {
  return JSON.stringify(snippetToRaw(s));
}

/** A snippet as stored (saved lanes). */
export function snippetToRaw(s: Snippet): object {
  const g = s.graph;
  return {
    format: s.format,
    version: s.version,
    nodes: Object.values(g.nodes),
    lanes: Object.values(g.lanes),
    cables: Object.values(g.cables),
  };
}

/** Reads a snippet from clipboard text; null if the text is not one. */
export function snippetFromText(text: string, cat: Catalogue): Snippet | null {
  if (text.length > 2_000_000 || !text.trimStart().startsWith('{')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return snippetFromRaw(raw, cat);
}

/** Reads a stored snippet; null if it is not one. */
export function snippetFromRaw(raw: unknown, cat: Catalogue): Snippet | null {
  if (!isObject(raw) || raw.format !== SNIPPET_FORMAT) return null;
  if (typeof raw.version !== 'number' || raw.version > SNIPPET_VERSION) return null;
  const graph = buildGraph(
    cat,
    list(raw.nodes).map(parseNode),
    list(raw.lanes).map(parseLane),
    list(raw.cables).map(parseCable),
  );
  return { format: SNIPPET_FORMAT, version: SNIPPET_VERSION, graph };
}
