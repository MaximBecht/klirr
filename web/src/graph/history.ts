// Undo and redo. Graphs are immutable and small, so the history keeps whole graphs.

import type { Graph } from './types';

export class History {
  private past: Graph[] = [];
  private future: Graph[] = [];
  private present: Graph;
  /** Key of the step that is still open for merging (a drag, a knob turn). */
  private openKey: string | null = null;

  constructor(
    initial: Graph,
    private readonly limit = 200,
  ) {
    this.present = initial;
  }

  get current(): Graph {
    return this.present;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /**
   * Records a change. Consecutive changes with the same `mergeKey` (the moves of one drag, the
   * values of one knob turn) form one undo step until `seal` is called or another key comes.
   * A change to the same graph is ignored.
   */
  push(next: Graph, mergeKey?: string): void {
    if (next === this.present) return;
    const merge = mergeKey !== undefined && mergeKey === this.openKey;
    if (!merge) {
      this.past.push(this.present);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.present = next;
    this.future = [];
    this.openKey = mergeKey ?? null;
  }

  /** Closes the open step: the next change starts a new one even with the same key. */
  seal(): void {
    this.openKey = null;
  }

  /** Whether `graph` is what there is now, or was before it: not something undone. */
  isPartOf(graph: Graph): boolean {
    return graph === this.present || this.past.includes(graph);
  }

  undo(): Graph | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(this.present);
    this.present = prev;
    this.openKey = null;
    return prev;
  }

  redo(): Graph | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(this.present);
    this.present = next;
    this.openKey = null;
    return next;
  }

  /** Starts over from `graph` (a loaded preset): nothing to undo. */
  reset(graph: Graph): void {
    this.past = [];
    this.future = [];
    this.present = graph;
    this.openKey = null;
  }
}
