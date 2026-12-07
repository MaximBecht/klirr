// The footswitches of lanes. The engine knows no lanes, so a lane that can be bypassed gets two
// nodes there that the user never sees: one in front of it, which sends the signal through the
// lane or past it, and one behind it, where both ways meet. Pressing the footswitch only moves
// a switch on the first, so nothing is re-patched, and echoes in the lane ring out.

import type { Catalogue } from './catalogue';
import {
  cableAt,
  endInfo,
  endVertex,
  laneContents,
  laneDepth,
  laneWithin,
  reaches,
  sameEnd,
  signalAdjacency,
} from './model';
import { filterRecord, mapRecord } from './ops';
import type { Cable, Channels, End, Graph, GraphNode, Lane } from './types';

/**
 * Whether a lane can be bypassed: there are nodes in it, and one way in and one way out, so that
 * it is clear where the signal goes instead. (A device input or output would be a way too.)
 */
export function hasFootswitch(g: Graph, cat: Catalogue, lane: Lane): boolean {
  return waysOf(g, cat, lane) !== null;
}

/** The lanes that are bypassed, and those inside them. */
export function bypassedLanes(g: Graph, cat: Catalogue): Set<string> {
  const lanes = Object.values(g.lanes);
  const off = lanes.filter((l) => l.bypass && hasFootswitch(g, cat, l));
  const isOff = (lane: string) => off.some((l) => laneWithin(g, lane, l.id));
  return new Set(lanes.map((l) => l.id).filter(isOff));
}

/** The outer faces of a lane's jacks, if it can be bypassed. */
function waysOf(g: Graph, cat: Catalogue, lane: Lane): { input: End; output: End } | null {
  const { laneSwitch } = cat;
  const [input, ...inputs] = lane.jacks.filter((j) => j.dir === 'in');
  const [output, ...outputs] = lane.jacks.filter((j) => j.dir === 'out');
  if (!laneSwitch || !input || !output || inputs.length + outputs.length > 0) return null;
  if (input.kind !== 'audio' || output.kind !== 'audio') return null;
  const { nodes } = laneContents(g, lane.id);
  const isDevice = (id: string) => {
    const category = cat.get(g.nodes[id]?.type ?? '')?.category;
    return category === 'input' || category === 'output';
  };
  if (nodes.length === 0 || nodes.some(isDevice)) return null;
  return { input: { id: lane.id, port: input.id }, output: { id: lane.id, port: output.id } };
}

/** Whether a cable carries a mono or a stereo signal. */
export function signalChannels(g: Graph, cat: Catalogue, cable: Cable): Channels {
  return channelsFrom(g, cat, cable.from);
}

/**
 * Whether the jack `end` gives a mono or a stereo signal: what the node gives that it comes from.
 * What comes out of a lane with a footswitch is stereo if it is either through the lane or past
 * it, whether or not the lane is bypassed.
 */
export function channelsFrom(g: Graph, cat: Catalogue, end: End): Channels {
  const cables = Object.values(g.cables);
  const ends = [end];
  const seen = new Set<string>();
  /** Goes on where the cable into a jack comes from. */
  const follow = (jack: End) => {
    const feeding = cables.find((c) => sameEnd(c.to, jack));
    if (feeding) ends.push(feeding.from);
  };
  for (let e = ends.pop(); e; e = ends.pop()) {
    if (g.nodes[e.id] && endInfo(g, cat, e)?.channels === 2) return 2;
    const lane = g.lanes[e.id];
    if (!lane || seen.has(endVertex(e))) continue;
    seen.add(endVertex(e));
    follow(e.inner ? { id: e.id, port: e.port } : { ...e, inner: true });
    const ways = waysOf(g, cat, lane);
    if (ways && sameEnd(ways.output, e)) follow(ways.input);
  }
  return 1;
}

/**
 * The graph with the nodes that switch its lanes. A lane that lets nothing through gets none
 * while it is on, so what comes after it is seen to be unplugged.
 */
export function withFootswitches(g: Graph, cat: Catalogue): Graph {
  const { laneSwitch } = cat;
  if (!laneSwitch || Object.keys(g.lanes).length === 0) return g;
  const { split, join, config } = laneSwitch;
  const nodes = { ...g.nodes };
  const cables = { ...g.cables };
  const cut: string[] = [];
  let any = false;

  // Where the signal goes. It ends at nodes of types that are missing.
  const known = filterRecord(g.nodes, (n) => cat.get(n.type) !== undefined);
  const flow = signalAdjacency({ ...g, nodes: known }, cat);
  // From the inside out: the signal may get through a lane only past one that is in it.
  const inward = Object.values(g.lanes).sort((a, b) => laneDepth(g, b.id) - laneDepth(g, a.id));
  for (const lane of inward) {
    const ways = waysOf(g, cat, lane);
    const before = ways && cableAt(g, ways.input);
    const after = ways && cableAt(g, ways.output);
    if (!before || !after) continue;
    const [from, to] = [endVertex(ways.input), endVertex(ways.output)];
    if (lane.bypass) flow.set(from, [...(flow.get(from) ?? []), to]);
    else if (!reaches(flow, from, to)) continue;

    const ids = { split: `${lane.id}/split`, join: `${lane.id}/join` };
    const hidden = (end: End) => ({
      lane: lane.parent,
      y: lane.y,
      config: config(channelsFrom(g, cat, end) === 2),
      bypass: false,
    });
    nodes[ids.split] = {
      ...hidden(before.from),
      id: ids.split,
      type: split.type,
      x: lane.x,
      params: split.params(!lane.bypass),
    };
    nodes[ids.join] = {
      ...hidden(ways.output),
      id: ids.join,
      type: join.type,
      x: lane.x + lane.w,
      params: {},
    };
    const plug = (id: string, a: End, b: End) => {
      cables[id] = { id, from: a, to: b };
    };
    // The cables at either end may have been moved to the nodes of a lane next to this one.
    plug(before.id, (cables[before.id] ?? before).from, { id: ids.split, port: split.input });
    plug(after.id, { id: ids.join, port: join.output }, (cables[after.id] ?? after).to);
    plug(`${lane.id}/in`, { id: ids.split, port: split.lane }, ways.input);
    plug(`${lane.id}/out`, ways.output, { id: ids.join, port: join.lane });
    plug(`${lane.id}/past`, { id: ids.split, port: split.past }, { id: ids.join, port: join.past });
    any = true;
    if (lane.bypass && lane.cutOff) cut.push(lane.id);
  }
  if (!any) return g;

  // A bypassed node is reset, and costs no time. Splitters and mixers hold no echoes, and have
  // to go on passing the signal until it goes past the lane.
  const isCut = (n: GraphNode) =>
    cut.some((l) => laneWithin(g, n.lane, l)) && cat.get(n.type)?.category !== 'utility';
  return {
    ...g,
    nodes: mapRecord(nodes, (n) => (isCut(n) && !n.bypass ? { ...n, bypass: true } : n)),
    cables,
  };
}
