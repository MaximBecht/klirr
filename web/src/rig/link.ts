// Keeps the audio engine playing the rig the editor shows. Turning a knob must not re-patch
// the engine (which dips the sound), and moving a node must not send anything at all.

import type { AmpEngine } from '../audio/types';
import { flatten, type Catalogue, type FlatGraph, type Graph } from '../graph';

export type RigEngine = Pick<AmpEngine, 'setRig' | 'setNodeParam' | 'setNodeBypass'>;

export class RigLink {
  /** What the engine was told last; null at first, or after it refused a graph. */
  private sent: FlatGraph | null = null;

  constructor(
    private readonly engine: RigEngine,
    private readonly cat: Catalogue,
    private readonly onError: (message: string) => void,
  ) {}

  /** Brings the engine to `g`, with as little as possible. */
  update(g: Graph): void {
    const next = flatten(g, this.cat);
    const before = this.sent;
    this.sent = next;
    if (!before || patchKey(before) !== patchKey(next)) {
      this.engine.setRig(next).catch((err: unknown) => {
        // Later changes may build on the refused graph: send the whole of it next time.
        this.sent = null;
        this.onError(err instanceof Error ? err.message : String(err));
      });
      return;
    }
    const old = new Map(before.nodes.map((n) => [n.id, n]));
    for (const n of next.nodes) {
      const was = old.get(n.id);
      if (!was) continue;
      if (was.bypass !== n.bypass) this.engine.setNodeBypass(n.id, n.bypass);
      for (const [name, value] of Object.entries(n.params)) {
        if (was.params[name] !== value) this.engine.setNodeParam(n.id, name, value);
      }
    }
  }
}

/**
 * What needs the engine re-patched if it changes: nodes, their config, and cables. Not their
 * order, which depends on where nodes are drawn.
 */
function patchKey(g: FlatGraph): string {
  const nodes = g.nodes.map((n) => JSON.stringify([n.id, n.type, Object.entries(n.config).sort()]));
  const cables = g.cables.map((c) =>
    JSON.stringify([c.from.node, c.from.port, c.to.node, c.to.port]),
  );
  return [...nodes.sort(), ...cables.sort()].join('\n');
}
