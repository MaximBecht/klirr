// Keeps the audio engine playing the rig the editor shows. Turning a knob must not re-patch
// the engine (which dips the sound), and moving a node must not send anything at all. A rig
// with files (NAM models, impulse responses) waits until they are loaded; the one before plays on
// meanwhile.

import type { AmpEngine } from '../audio/types';
import { flatten, type Catalogue, type FlatGraph, type Graph } from '../graph';
import { NAM_PREFIX } from '../models/types';
import { P, spec } from '../params';
import { irOf } from './catalogue';

export type RigEngine = Pick<AmpEngine, 'setRig' | 'setNodeParam' | 'setNodeBypass'>;

export interface RigLinkOptions {
  engine: RigEngine;
  cat: Catalogue;
  /** Gets a NAM model ready for the engine. */
  loadModel: (id: string) => Promise<void>;
  /** The engine refused a rig. */
  onError: (message: string) => void;
  /** A model would not load: its type is out of the catalogue now. */
  onModelError: (id: string, message: string) => void;
  /** Whether there is an impulse response with this key. */
  hasIr: (key: string) => boolean;
  /** Gets an impulse response ready for the engine. */
  loadIr: (key: string) => Promise<void>;
  /** An impulse response would not load: its cabinets sound like the default one. */
  onIrError: (key: string, message: string) => void;
}

export class RigLink {
  /** The rig the editor shows. */
  private graph: Graph | null = null;
  /** What the engine was told last; null at first, or after it refused a graph. */
  private sent: FlatGraph | null = null;
  /** The models the engine has, and those on their way to it. */
  private readonly loaded = new Set<string>();
  private readonly loading = new Set<string>();
  /** Likewise the impulse responses, and those that cannot be loaded. */
  private readonly irs = new Set<string>();
  private readonly loadingIrs = new Set<string>();
  private readonly badIrs = new Set<string>();

  constructor(private readonly opts: RigLinkOptions) {}

  /** Brings the engine to `g`, with as little as possible. */
  update(g: Graph): void {
    this.graph = g;
    const next = this.withoutLostIrs(flatten(g, this.opts.cat));
    const needsModels = this.needsModels(next);
    if (this.needsIrs(next) || needsModels) return;
    const { engine } = this.opts;
    const before = this.sent;
    this.sent = next;
    if (!before || patchKey(before) !== patchKey(next)) {
      engine.setRig(next).catch((err: unknown) => {
        // Later changes may build on the refused graph: send the whole of it next time.
        this.sent = null;
        this.opts.onError(messageOf(err));
      });
      return;
    }
    const old = new Map(before.nodes.map((n) => [n.id, n]));
    for (const n of next.nodes) {
      const was = old.get(n.id);
      if (!was) continue;
      if (was.bypass !== n.bypass) engine.setNodeBypass(n.id, n.bypass);
      for (const [name, value] of Object.entries(n.params)) {
        if (was.params[name] !== value) engine.setNodeParam(n.id, name, value);
      }
    }
  }

  /** Whether `rig` has to wait for models; loads them, then tries again. */
  private needsModels(rig: FlatGraph): boolean {
    const missing = rig.nodes
      .filter((n) => n.type.startsWith(NAM_PREFIX))
      .map((n) => n.type.slice(NAM_PREFIX.length))
      .filter((id) => !this.loaded.has(id));
    for (const id of missing) void this.load(id);
    return missing.length > 0;
  }

  /** The rig with the default cabinet in place of impulse responses that cannot be had. */
  private withoutLostIrs(rig: FlatGraph): FlatGraph {
    const nodes = rig.nodes.map((n) => {
      const key = irOf(n);
      if (key === null || (this.opts.hasIr(key) && !this.badIrs.has(key))) return n;
      return { ...n, params: { ...n.params, cabinet: spec(P.Cabinet).default } };
    });
    return { ...rig, nodes };
  }

  /** Whether `rig` has to wait for impulse responses; loads them, then tries again. */
  private needsIrs(rig: FlatGraph): boolean {
    const missing = rig.nodes
      .map(irOf)
      .filter((key) => key !== null)
      .filter((key) => !this.irs.has(key));
    for (const key of new Set(missing)) void this.loadIr(key);
    return missing.length > 0;
  }

  private async loadIr(key: string): Promise<void> {
    if (this.loadingIrs.has(key)) return;
    this.loadingIrs.add(key);
    try {
      await this.opts.loadIr(key);
      this.irs.add(key);
    } catch (err) {
      this.badIrs.add(key);
      this.opts.onIrError(key, messageOf(err));
    } finally {
      this.loadingIrs.delete(key);
    }
    if (this.graph) this.update(this.graph);
  }

  private async load(id: string): Promise<void> {
    if (this.loading.has(id)) return;
    this.loading.add(id);
    const { cat, loadModel, onModelError } = this.opts;
    try {
      await loadModel(id);
      this.loaded.add(id);
    } catch (err) {
      cat.unregister(NAM_PREFIX + id);
      onModelError(id, messageOf(err));
    } finally {
      this.loading.delete(id);
    }
    if (this.graph) this.update(this.graph);
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
