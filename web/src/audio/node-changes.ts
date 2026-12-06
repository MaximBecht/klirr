// Changes to the nodes of a running rig: collected, so that a turning knob sends a message
// every few milliseconds rather than one per pixel, and recorded in the graph.

import type { FlatGraph, FlatNode } from '../graph';

/** Parameter changes waiting to be sent: the latest value of each. */
export class NodeChanges {
  private readonly values = new Map<string, Map<string, number>>();

  set(node: string, name: string, value: number): void {
    const params = this.values.get(node) ?? new Map<string, number>();
    this.values.set(node, params.set(name, value));
  }

  clear(): void {
    this.values.clear();
  }

  /** Every change, and starts over. */
  take(): [node: string, name: string, value: number][] {
    const out = [...this.values].flatMap(([node, params]) =>
      [...params].map(([name, value]): [string, string, number] => [node, name, value]),
    );
    this.clear();
    return out;
  }
}

export function withNodeParam(g: FlatGraph, node: string, name: string, value: number): FlatGraph {
  return mapNode(g, node, (n) => ({ ...n, params: { ...n.params, [name]: value } }));
}

export function withNodeBypass(g: FlatGraph, node: string, bypass: boolean): FlatGraph {
  return mapNode(g, node, (n) => ({ ...n, bypass }));
}

function mapNode(g: FlatGraph, id: string, f: (n: FlatNode) => FlatNode): FlatGraph {
  return { ...g, nodes: g.nodes.map((n) => (n.id === id ? f(n) : n)) };
}
