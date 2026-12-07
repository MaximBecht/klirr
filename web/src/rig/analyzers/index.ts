// The analyzer nodes of the rig: keeps a picture for each and feeds it what the node hears.

import type { Tap } from '../../audio/types';
import type { Graph, GraphNode } from '../../graph';
import { CompareView } from './compare-view';
import { OscilloscopeView } from './oscilloscope-view';
import { StereoView } from './stereo-view';
import { LevelView, SpectrumView, type AnalyzerView } from './view';

/** After this long without a signal, a picture goes blank, in ms. */
const SILENT_MS = 1000;

const VIEWS: Readonly<Record<string, () => AnalyzerView>> = {
  level: () => new LevelView({ w: 208, h: 112 }),
  spectrum: () => new SpectrumView({ w: 304, h: 144 }),
  stereo: () => new StereoView({ w: 272, h: 144 }),
  compare: () => new CompareView({ w: 336, h: 160 }),
  oscilloscope: () => new OscilloscopeView({ w: 304, h: 144 }),
};

interface Entry {
  type: string;
  view: AnalyzerView;
  frozen: boolean;
  /** When it last heard something; null if it is blank. */
  heardAt: number | null;
}

export class Analyzers {
  /** By node. They stay while the node does, also when its lane is closed. */
  private readonly entries = new Map<string, Entry>();
  private drawing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `sampleRate` tells the rate audio runs at; null while it does not run. */
  constructor(private readonly sampleRate: () => number | null) {}

  /** The picture of a node; null if it is no analyzer. */
  view(node: GraphNode): AnalyzerView | null {
    const known = this.entries.get(node.id);
    if (known?.type === node.type) {
      this.drawSoon();
      return known.view;
    }
    const view = VIEWS[node.type]?.();
    if (!view) return null;
    this.entries.set(node.id, { type: node.type, view, frozen: node.bypass, heardAt: null });
    this.drawSoon();
    return view;
  }

  /** Forgets nodes that are gone, and learns which are frozen. */
  update(g: Graph): void {
    for (const [id, entry] of this.entries) {
      const node = g.nodes[id];
      if (node?.type === entry.type) entry.frozen = node.bypass;
      else this.entries.delete(id);
    }
  }

  hear(taps: readonly Tap[]): void {
    const rate = this.sampleRate();
    if (rate === null) return;
    const now = performance.now();
    for (const { node, channels } of taps) {
      const entry = this.entries.get(node);
      if (!entry) continue;
      entry.view.hear(channels, rate);
      entry.heardAt = now;
    }
    this.blankSilent();
    this.drawSoon();
    // The pictures go blank when audio stops.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.blankSilent();
    }, SILENT_MS + 50);
  }

  /** Blanks the pictures that nothing comes to any more, but not the frozen ones. */
  private blankSilent(): void {
    const before = performance.now() - SILENT_MS;
    for (const entry of this.entries.values()) {
      if (entry.frozen || entry.heardAt === null || entry.heardAt > before) continue;
      entry.heardAt = null;
      entry.view.clear();
      entry.view.redraw();
    }
  }

  private drawSoon(): void {
    if (this.drawing) return;
    this.drawing = true;
    requestAnimationFrame(() => {
      this.drawing = false;
      for (const { view } of this.entries.values()) view.draw();
    });
  }
}
