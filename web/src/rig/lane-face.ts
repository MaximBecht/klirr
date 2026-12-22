// A lane on the canvas: the area behind its contents, and in front of the cables its title
// bar, its jacks and the corner to size it by. Closed, it is a block like a node. A lane that
// can be bypassed has a light in the corner, as nodes have, and a footswitch when it is closed.

import {
  JACK_SPACING,
  LANE_HEADER,
  LANE_JACK_INSET,
  LANE_LEAD,
  laneRect,
  type Lane,
  type LaneJack,
} from '../graph';
import { icon } from '../ui/icons';
import { el } from '../ui/knob';
import { bypassNote } from './face';

export interface LaneState {
  selected: boolean;
  /** Whether anything in it makes sound. */
  live: boolean;
  /** How many nodes are in it, at any depth. */
  count: number;
  /** How deep it is nested; deeper ones lie on top. */
  depth: number;
  /** What letting go of the items being dragged would do. */
  drop: 'enter' | 'leave' | null;
  /** The jacks a stereo signal goes through, by id. */
  stereo: ReadonlySet<string>;
  /** Whether it can be bypassed. */
  footswitch: boolean;
  /** Whether it is bypassed, or a lane around it is. */
  off: boolean;
}

export interface LaneHandlers {
  onToggle: (lane: string) => void;
  onBypass: (lane: string) => void;
}

/** What a face is built from: while it stays the same the face is updated, else rebuilt. */
export function laneKey(lane: Lane): string {
  return JSON.stringify(lane.jacks);
}

export class LaneFace {
  readonly back = el('div', 'rig-lane');
  readonly front = el('div', 'rig-lane-front');
  /** The jacks' outer and inner faces, by jack id. */
  readonly jacks = new Map<string, HTMLButtonElement>();
  readonly innerJacks = new Map<string, HTMLButtonElement>();
  readonly key: string;
  private readonly head = el('div', 'rig-lane-head');
  private readonly toggle = el('button', 'rig-lane-toggle');
  private readonly title = el('span', 'rig-title');
  private readonly count = el('span', 'rig-lane-count');
  private readonly led = el('button', 'rig-led');
  private readonly footswitch = el('button', 'rig-footswitch');
  /** The way past a closed lane. */
  private readonly past = el('div', 'rig-lane-past');

  constructor(lane: Lane, { onToggle, onBypass }: LaneHandlers) {
    this.key = laneKey(lane);
    this.front.dataset.lane = lane.id;
    this.head.tabIndex = 0;
    this.head.setAttribute('role', 'group');
    this.toggle.type = 'button';
    this.toggle.append(icon('chevron'));
    this.toggle.addEventListener('click', () => {
      onToggle(lane.id);
    });
    for (const b of [this.led, this.footswitch]) {
      b.type = 'button';
      b.addEventListener('click', () => {
        onBypass(lane.id);
      });
    }
    this.head.append(this.toggle, this.title, this.count, this.led);
    this.front.append(this.head, el('div', 'rig-lane-resize'), this.past, this.footswitch);
    for (const dir of ['in', 'out'] as const) {
      const side = lane.jacks.filter((j) => j.dir === dir);
      side.forEach((jack, i) => {
        this.addJack(jack, i);
      });
    }
  }

  private addJack(jack: LaneJack, row: number): void {
    const { dir } = jack;
    // As `jackPosition` in the graph's geometry has it.
    const top = `calc(var(--lead) + ${LANE_HEADER + JACK_SPACING * (row + 0.5)}px)`;
    const button = (inner: boolean) => {
      const b = el('button', `rig-jack rig-jack--${dir}${inner ? ' rig-jack--inner' : ''}`);
      b.type = 'button';
      b.dataset.port = jack.id;
      if (inner) b.dataset.inner = '';
      const inset = inner ? LANE_JACK_INSET : 0;
      b.style.left = dir === 'in' ? `${inset}px` : `calc(100% - ${inset}px)`;
      b.style.top = top;
      b.append(el('span', 'rig-plug'));
      (inner ? this.innerJacks : this.jacks).set(jack.id, b);
      return b;
    };
    const label = el('span', `rig-jack-label rig-jack-label--${dir}`);
    label.textContent = jack.label;
    label.style.top = top;
    this.front.append(button(false), button(true), label);
  }

  update(lane: Lane, state: LaneState): void {
    const { x, y, w, h } = laneRect(lane);
    for (const e of [this.back, this.front]) {
      e.style.transform = `translate(${x}px, ${y}px)`;
      e.style.width = `${w}px`;
      e.style.height = `${h}px`;
      e.style.zIndex = String(state.depth);
      e.classList.toggle('is-closed', lane.collapsed);
      e.classList.toggle('is-selected', state.selected);
      e.classList.toggle('is-unplugged', !state.live);
      e.classList.toggle('is-off', state.off);
      e.classList.toggle('is-entered', state.drop === 'enter');
      e.classList.toggle('is-left', state.drop === 'leave');
    }
    this.front.style.setProperty('--lead', `${lane.collapsed ? 0 : LANE_LEAD}px`);
    this.title.textContent = lane.name;
    this.title.title = lane.name;
    this.count.textContent = String(state.count);
    this.count.title = state.count === 1 ? '1 node' : `${state.count} nodes`;
    this.head.setAttribute('aria-label', `Lane ${lane.name}`);
    for (const [b, label] of [
      [this.led, `${lane.name}: on or bypassed`],
      [this.footswitch, `${lane.name}: footswitch`],
    ] as const) {
      b.hidden = !state.footswitch;
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-pressed', String(!lane.bypass));
      b.title = bypassNote(lane.bypass);
    }
    this.past.hidden = !(state.footswitch && lane.bypass);
    const action = `${lane.collapsed ? 'Open' : 'Close'} lane ${lane.name}`;
    this.toggle.setAttribute('aria-label', action);
    this.toggle.setAttribute('aria-expanded', String(!lane.collapsed));
    this.toggle.title = lane.collapsed ? 'Open' : 'Close';
    for (const j of lane.jacks) {
      const stereo = state.stereo.has(j.id);
      const what = `${lane.name}, ${j.dir === 'in' ? 'input' : 'output'} ${j.label}`;
      const label = (inner: string) => `${what}${inner}${stereo ? ', stereo' : ''}`;
      this.jacks.get(j.id)?.setAttribute('aria-label', label(''));
      this.innerJacks.get(j.id)?.setAttribute('aria-label', label(', inside'));
      for (const jacks of [this.jacks, this.innerJacks]) {
        jacks.get(j.id)?.classList.toggle('rig-jack--stereo', stereo);
      }
    }
  }

  remove(): void {
    this.back.remove();
    this.front.remove();
  }
}
