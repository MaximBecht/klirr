// The looper nodes of the rig: what their faces show of the loop, and their buttons.

import type { Tap } from '../audio/types';
import type { Graph, GraphNode } from '../graph';
import { setIcon, setLabel, type IconName } from '../ui/icons';
import { el } from '../ui/knob';

export const LOOPER = 'looper';

/** What a looper can be told to do, as the engine calls it. */
export type LooperAction = 'press' | 'stop' | 'undo' | 'clear';

/** The engine's numbers for what a looper does. */
const STATES = ['empty', 'recording', 'playing', 'overdubbing', 'stopped'] as const;
export type LooperState = (typeof STATES)[number];

export interface LooperStatus {
  state: LooperState;
  /** Where it plays, how long the loop is (so far) and may get, in seconds. */
  position: number;
  length: number;
  max: number;
  /** What undo would do. */
  undo: 'nothing' | 'undo' | 'redo';
}

/** Reads what the engine says of a looper (`klirr_rig::LooperNode::status`). */
export function looperStatus(values: Float32Array | undefined): LooperStatus | null {
  const [state = NaN, position = 0, length = 0, max = 0, undo = 0] = values ?? [];
  const name = STATES[state];
  if (name === undefined) return null;
  return { state: name, position, length, max, undo: UNDO[undo] ?? 'nothing' };
}

const UNDO = ['nothing', 'undo', 'redo'] as const;

/** What the footswitch would do next. */
const NEXT: Readonly<Record<LooperState, readonly [IconName, string]>> = {
  empty: ['record', 'Record'],
  recording: ['play', 'Play'],
  playing: ['record', 'Overdub'],
  overdubbing: ['play', 'Play'],
  stopped: ['play', 'Play'],
};

const s = (seconds: number) => seconds.toFixed(1);

/** The line that says what a looper does; without a status, audio is off. */
export function looperText(status: LooperStatus | null): string {
  if (!status) return 'AUDIO IS OFF';
  const { state, position, length } = status;
  switch (state) {
    case 'empty':
      return 'NO LOOP YET';
    case 'recording':
      return `REC ${s(length)} s`;
    case 'playing':
      return `PLAY ${s(position)} / ${s(length)} s`;
    case 'overdubbing':
      return `DUB ${s(position)} / ${s(length)} s`;
    case 'stopped':
      return `STOP ${s(length)} s`;
  }
}

/** How much of the bar is filled, 0 to 1: of the loop, or of the longest there can be. */
export function looperProgress(status: LooperStatus | null): number {
  if (!status || status.length === 0) return 0;
  const { state, position, length, max } = status;
  return Math.min(1, state === 'recording' ? length / max : position / length);
}

class LooperView {
  /** The bar and the line that says what it does. */
  readonly display = el('div', 'rig-loop');
  /** The footswitch, and what it would do next. */
  readonly pedal = el('div', 'rig-loop-pedal');
  readonly buttons = el('div', 'mode-buttons');
  status: LooperStatus | null = null;
  /** When the engine last told something of it. */
  heardAt = -Infinity;
  bypassed = false;
  private readonly bar = el('div', 'rig-loop-bar');
  private readonly readout = el('span', 'rig-readout');
  private readonly footswitch: HTMLButtonElement;
  private readonly next = el('span', 'rig-loop-next');
  private readonly stop: HTMLButtonElement;
  private readonly undo: HTMLButtonElement;
  private readonly clear: HTMLButtonElement;

  constructor(act: (action: LooperAction) => void) {
    const button = (className: string, action: LooperAction, title: string) => {
      const b = el('button', className);
      b.type = 'button';
      b.title = title;
      if (action === 'press' || action === 'stop') {
        // In time with the music: when it goes down, not when it comes up again.
        b.addEventListener('pointerdown', (e) => {
          if (e.button === 0) act(action);
        });
        b.addEventListener('click', (e) => {
          if (e.detail === 0) act(action); // from the keyboard
        });
      } else {
        b.addEventListener('click', () => {
          act(action);
        });
      }
      return b;
    };
    const track = el('div', 'rig-loop-track');
    track.append(this.bar);
    this.display.append(track, this.readout);
    this.footswitch = button('rig-footswitch', 'press', '');
    this.pedal.append(this.footswitch, this.next);
    this.stop = button('mode-btn', 'stop', 'Stop, and keep the loop');
    setIcon(this.stop, 'stop', 'Stop');
    this.undo = button('mode-btn', 'undo', '');
    this.clear = button('mode-btn', 'clear', 'Forget the loop');
    setIcon(this.clear, 'trash', 'Clear');
    this.buttons.append(this.stop, this.undo, this.clear);
    this.render();
  }

  render(): void {
    const { status } = this;
    const state = status?.state ?? 'empty';
    this.display.dataset.state = state;
    this.pedal.dataset.state = state;
    this.readout.textContent = looperText(status);
    this.bar.style.width = `${looperProgress(status) * 100}%`;
    const [next, text] = NEXT[state];
    setLabel(this.next, next, text);
    this.footswitch.setAttribute('aria-label', `Looper: ${text}`);
    this.footswitch.title = text;
    const usable = status !== null && !this.bypassed;
    this.footswitch.disabled = !usable;
    this.stop.disabled = !usable || state === 'empty' || state === 'stopped';
    this.clear.disabled = !usable || state === 'empty';
    this.undo.disabled = !usable || status.undo === 'nothing';
    const redo = status?.undo === 'redo';
    setIcon(this.undo, redo ? 'redo' : 'undo', redo ? 'Redo' : 'Undo');
    this.undo.title = redo ? 'Bring the last overdub back' : 'Take the last overdub back';
  }
}

export type { LooperView };

/** A looper that the engine says nothing of for this long is not running, in ms. */
const SILENT_MS = 1000;

export class Loopers {
  /** By node. They stay while the node does, also when its lane is closed. */
  private readonly views = new Map<string, LooperView>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly act: (node: string, action: LooperAction) => void) {}

  /** What the face of a looper shows; null for any other node. */
  view(node: GraphNode): LooperView | null {
    if (node.type !== LOOPER) return null;
    const known = this.views.get(node.id);
    if (known) return known;
    const view = new LooperView((action) => {
      this.act(node.id, action);
    });
    this.views.set(node.id, view);
    return view;
  }

  /** Whether a looper has something recorded. */
  hasLoop(node: string): boolean {
    return (this.views.get(node)?.status?.length ?? 0) > 0;
  }

  /** Forgets nodes that are gone, and learns which are bypassed. */
  update(g: Graph): void {
    for (const [id, view] of this.views) {
      const node = g.nodes[id];
      if (node?.type !== LOOPER) {
        this.views.delete(id);
      } else if (view.bypassed !== node.bypass) {
        view.bypassed = node.bypass;
        view.render();
      }
    }
  }

  hear(taps: readonly Tap[]): void {
    const now = performance.now();
    for (const { node, channels } of taps) {
      const view = this.views.get(node);
      const status = looperStatus(channels[0]);
      if (!view || !status) continue;
      view.status = status;
      view.heardAt = now;
      view.render();
    }
    if (this.views.size === 0) return;
    // When audio stops, the loops are gone.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const before = performance.now() - SILENT_MS;
      for (const view of this.views.values()) {
        if (view.heardAt > before) continue;
        view.status = null;
        view.render();
      }
    }, SILENT_MS + 50);
  }
}
