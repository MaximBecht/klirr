// The sample player nodes of the rig: what their faces show, and their buttons.

import type { Tap } from '../audio/types';
import type { Graph, GraphNode } from '../graph';
import type { Samples } from '../samples/library';
import { playerProgress, playerStatus, playerText, type PlayerStatus } from '../samples/status';
import { setLabel } from '../ui/icons';
import { el } from '../ui/knob';

export const PLAYER = 'player';

/** What a sample player can be told to do, as the engine calls it. */
export type PlayerAction = 'play' | 'stop';

/** The key of what a sample player plays; empty for the first there is. */
export function sampleOf(node: GraphNode): string {
  const { sample } = node.config;
  return typeof sample === 'string' ? sample : '';
}

export interface PlayerHandlers {
  play: (node: string) => void;
  stop: (node: string) => void;
  /** Another recording was chosen; `playing` says whether it should go on with that. */
  choose: (node: string, key: string, playing: boolean) => void;
  /** Asks for a sound file to play. */
  open: (node: string) => void;
}

class PlayerView {
  /** What it plays, the bar and where that is. */
  readonly display = el('div', 'rig-loop');
  /** The footswitch, and what it would do next. */
  readonly pedal = el('div', 'rig-loop-pedal');
  readonly file = el('button', 'mode-btn');
  status: PlayerStatus | null = null;
  /** When the engine last told something of it. */
  heardAt = -Infinity;
  bypassed = false;
  /** Whether what it should play is not here. */
  private lost = false;
  private readonly menu = el('select', 'device-select rig-select');
  private readonly bar = el('div', 'rig-loop-bar');
  private readonly readout = el('span', 'rig-readout');
  private readonly footswitch = el('button', 'rig-footswitch');
  private readonly next = el('span', 'rig-loop-next');

  constructor(id: string, on: PlayerHandlers) {
    this.menu.setAttribute('aria-label', 'Sample');
    this.menu.addEventListener('change', () => {
      on.choose(id, this.menu.value, this.playing);
    });
    const track = el('div', 'rig-loop-track');
    track.append(this.bar);
    this.display.append(this.menu, track, this.readout);
    this.footswitch.type = 'button';
    // On the click, not as the pointer goes down: that may not start the audio in a browser.
    this.footswitch.addEventListener('click', () => {
      if (this.playing) on.stop(id);
      else on.play(id);
    });
    this.pedal.append(this.footswitch, this.next);
    this.file.type = 'button';
    setLabel(this.file, 'folder', 'File…');
    this.file.title = 'Load a sound file to play';
    this.file.addEventListener('click', () => {
      on.open(id);
    });
    this.render();
  }

  get playing(): boolean {
    return this.status?.playing === true;
  }

  /** Offers what there is to play, with `key` chosen: a file called `name`, if it is not here. */
  offer(samples: Samples, key: string, name: string): void {
    this.menu.replaceChildren(...samples.list().map((s) => new Option(s.name, s.key)));
    const sample = samples.find(key);
    if (!sample) this.menu.prepend(lostOption(key, name));
    this.menu.value = sample?.key ?? key;
    this.menu.classList.toggle('is-lost', !sample);
    this.menu.title = this.menu.selectedOptions[0]?.text ?? '';
    this.lost = !sample;
    this.render();
  }

  render(): void {
    const state = this.playing ? 'playing' : 'stopped';
    this.display.dataset.state = state;
    this.pedal.dataset.state = state;
    this.readout.textContent = playerText(this.status);
    this.bar.style.width = `${playerProgress(this.status) * 100}%`;
    const next = this.playing ? 'Stop' : 'Play';
    setLabel(this.next, this.playing ? 'stop' : 'play', next);
    this.footswitch.setAttribute('aria-label', `Sample player: ${next}`);
    this.footswitch.title = next;
    this.footswitch.disabled = this.bypassed || this.lost;
  }
}

export type { PlayerView };

/** Stands for a file that is not here, in a menu that has it chosen. */
export function lostOption(key: string, name: string): HTMLOptionElement {
  const option = new Option(`${name || 'File'} (not here)`, key);
  option.disabled = true;
  return option;
}

/** A player that the engine says nothing of for this long is not running, in ms. */
const SILENT_MS = 1000;

export class Players {
  /** By node. They stay while the node does, also when its lane is closed. */
  private readonly views = new Map<string, PlayerView>();
  /** What each plays: the key, and the file's name. */
  private readonly chosen = new Map<string, { key: string; name: string }>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly samples: Samples,
    private readonly handlers: PlayerHandlers,
  ) {
    samples.onChange(() => {
      for (const [id, view] of this.views) {
        const { key, name } = this.chosen.get(id) ?? { key: '', name: '' };
        view.offer(samples, key, name);
      }
    });
  }

  /** What the face of a sample player shows; null for any other node. */
  view(node: GraphNode): PlayerView | null {
    if (node.type !== PLAYER) return null;
    const known = this.views.get(node.id);
    if (known) return known;
    const view = new PlayerView(node.id, this.handlers);
    this.views.set(node.id, view);
    this.show(view, node);
    return view;
  }

  /** Forgets nodes that are gone, and learns what the others play and which are bypassed. */
  update(g: Graph): void {
    for (const [id, view] of this.views) {
      const node = g.nodes[id];
      if (node?.type === PLAYER) {
        this.show(view, node);
      } else {
        this.views.delete(id);
        this.chosen.delete(id);
      }
    }
  }

  private show(view: PlayerView, node: GraphNode): void {
    const key = sampleOf(node);
    if (this.chosen.get(node.id)?.key !== key) {
      const { fileName } = node.config;
      const name = typeof fileName === 'string' ? fileName : '';
      this.chosen.set(node.id, { key, name });
      view.offer(this.samples, key, name);
    }
    if (view.bypassed !== node.bypass) {
      view.bypassed = node.bypass;
      view.render();
    }
  }

  /** Whether any of them plays. */
  get playing(): boolean {
    return [...this.views.values()].some((v) => v.playing);
  }

  hear(taps: readonly Tap[]): void {
    const now = performance.now();
    for (const { node, channels } of taps) {
      const view = this.views.get(node);
      const status = playerStatus(channels[0]);
      if (!view || !status) continue;
      view.status = status;
      view.heardAt = now;
      view.render();
    }
    if (this.views.size === 0) return;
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
