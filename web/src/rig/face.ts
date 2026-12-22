// The face of a node on the canvas: title, knobs, switches, footswitch and jacks.

import {
  activeParams,
  isMissing,
  JACK_SPACING,
  NODE_HEADER,
  nodePorts,
  nodeSize,
  type Catalogue,
  type Graph,
  type GraphNode,
  type NodeTypeDef,
  type ParamDef,
  type PortSpec,
} from '../graph';
import { Knob, el } from '../ui/knob';
import { Segmented } from '../ui/segmented';
import type { AnalyzerView } from './analyzers/view';
import { canBypass, isNam, lookOf, missingNote, nameOf } from './catalogue';
import type { LooperView } from './looper';
import type { PlayerView } from './player';

export interface FaceHandlers {
  /** The picture of an analyzer; null for any other node. */
  picture: (node: GraphNode) => AnalyzerView | null;
  /** What a looper shows; null for any other node. */
  looper: (node: GraphNode) => LooperView | null;
  /** What a sample player shows; null for any other node. */
  player: (node: GraphNode) => PlayerView | null;
  /** The menu of a cabinet; null for any other node. */
  cabinet: (node: GraphNode) => HTMLSelectElement | null;
  onParam: (node: string, name: string, value: number) => void;
  onBypass: (node: string) => void;
}

/** What a face shows besides its node. */
export interface FaceState {
  selected: boolean;
  /** Whether it is on a path from an input to an output, so it makes sound. */
  live: boolean;
  /** Whether it is in a lane that is bypassed. */
  off: boolean;
}

/** Why a node is dimmed that is not bypassed. */
const UNPLUGGED_NOTE = 'Not heard: no cables lead through it from an input to the output';

/** What a light or a footswitch does next. */
export const bypassNote = (bypassed: boolean) =>
  bypassed ? 'Bypassed: click to switch it on' : 'On: click to bypass it';

/** Settings that change nothing of a face but what its own menu shows. */
const FILES = new Set(['ir', 'sample', 'fileName']);

/**
 * What a face is built from: while it stays the same the face is updated, else rebuilt. A
 * missing node's jacks come from its cables; it may not be missing for long (a NAM model).
 */
export function faceKey(g: Graph, cat: Catalogue, node: GraphNode): string {
  const ports = nodePorts(g, cat, node).map((p) => `${p.dir}:${p.id}`);
  const config = Object.entries(node.config).filter(([key]) => !FILES.has(key));
  return JSON.stringify([node.type, config, isMissing(cat, node), nameOf(cat, node), ports]);
}

export class NodeFace {
  readonly element = el('div', 'rig-node');
  readonly jacks = new Map<string, HTMLButtonElement>();
  readonly key: string;
  private readonly bypassButtons: HTMLButtonElement[] = [];
  /** Shows a parameter's value, by parameter name. */
  private readonly controls = new Map<string, (value: number) => void>();
  private freezeButton: HTMLButtonElement | null = null;
  /** Whether it has a Mix, at which it may not be heard at all. */
  private dry = false;

  constructor(
    g: Graph,
    cat: Catalogue,
    node: GraphNode,
    private readonly handlers: FaceHandlers,
  ) {
    this.key = faceKey(g, cat, node);
    const def = cat.get(node.type);
    const name = nameOf(cat, node);
    const { w, h } = nodeSize(g, cat, node);
    const e = this.element;
    e.dataset.node = node.id;
    e.style.width = `${w}px`;
    e.style.height = `${h}px`;
    e.tabIndex = 0;
    e.setAttribute('role', 'group');
    e.setAttribute('aria-label', name);
    if (def) e.classList.add(`rig-node--${def.category}`);
    e.classList.toggle('is-missing', isMissing(cat, node));

    const head = el('div', 'rig-head');
    const title = el('span', 'rig-title');
    title.textContent = name;
    if (isNam(node.type)) title.title = name; // it may be too long to show
    head.append(title);
    e.append(head);
    if (def) {
      if (canBypass(def) && def.category !== 'analyzer') {
        head.append(this.bypassButton('rig-led', node.id, `${name}: on or bypassed`));
        this.dry = def.params.some((p) => p.name === 'mix');
      }
      e.append(this.body(def, node));
    } else {
      const note = el('div', 'rig-body rig-missing');
      note.textContent = missingNote(node.type);
      e.append(note);
    }
    this.addJacks(nodePorts(g, cat, node), name, w);
  }

  private body(def: NodeTypeDef, node: GraphNode): HTMLElement {
    const body = el('div', 'rig-body');
    const view = this.handlers.picture(node);
    if (view) body.append(view.picture, this.figures(view, node.id));
    const looper = this.handlers.looper(node);
    const player = this.handlers.player(node);
    const machine = looper ?? player;
    if (machine) body.append(machine.display);
    const knobs = el('div', 'rig-knobs');
    const cabinet = this.handlers.cabinet(node);
    if (cabinet) body.append(el('div', 'rig-speaker'), cabinet);
    for (const p of cabinet ? [] : activeParams(def, node.config)) {
      const control = this.control(def, node.id, p);
      if (lookOf(def.key, p).kind === 'knob') knobs.append(control);
      else body.append(control);
    }
    if (knobs.childElementCount > 0) body.append(knobs);
    if (machine) {
      const row = el('div', 'rig-loop-row');
      row.append(knobs, machine.pedal);
      body.append(row);
      if (looper) body.append(looper.buttons);
      if (player) {
        // The way it ends, and the button for files.
        const buttons = el('div', 'mode-buttons');
        buttons.append(...body.querySelectorAll('.mode-buttons'), player.file);
        body.append(buttons);
      }
    } else if (def.category === 'pedal') {
      body.append(this.bypassButton('rig-footswitch', node.id, `${def.label}: footswitch`));
    }
    return body;
  }

  /** The line below an analyzer's picture. */
  private figures(view: AnalyzerView, id: string): HTMLElement {
    const freeze = el('button', 'mode-btn');
    freeze.type = 'button';
    freeze.textContent = 'Freeze';
    freeze.title = 'Keep this picture. The sound goes on.';
    freeze.addEventListener('click', () => {
      this.handlers.onBypass(id);
    });
    this.freezeButton = freeze;
    const line = el('div', 'rig-figures');
    line.append(view.readout, freeze);
    return line;
  }

  private control(def: NodeTypeDef, id: string, p: ParamDef): HTMLElement {
    const look = lookOf(def.key, p);
    const change = (v: number) => {
      this.handlers.onParam(id, p.name, v);
    };
    if (look.kind === 'knob') {
      const knob = new Knob({
        ...look,
        spec: p,
        label: p.label,
        // Scrolling zooms the canvas, whatever is under the pointer.
        scrollNeedsFocus: true,
        onInput: change,
      });
      this.controls.set(p.name, (v) => {
        if (knob.current !== v) knob.setValue(v);
      });
      knob.element.dataset.param = p.name;
      if (p.name === 'mix') knob.element.title = 'At 0, nothing of this effect is heard';
      return knob.element;
    }
    if (look.kind === 'buttons') {
      const buttons = new Segmented(p.label, look.names, change);
      this.controls.set(p.name, (v) => {
        buttons.select(v);
      });
      return buttons.element;
    }
    const menu = el('select', 'device-select rig-select');
    menu.setAttribute('aria-label', p.label);
    look.names.forEach((name, i) => {
      menu.append(new Option(name, String(i)));
    });
    menu.addEventListener('change', () => {
      change(Number(menu.value));
    });
    this.controls.set(p.name, (v) => {
      menu.value = String(v);
    });
    return menu;
  }

  private bypassButton(className: string, id: string, label: string): HTMLButtonElement {
    const b = el('button', className);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      this.handlers.onBypass(id);
    });
    this.bypassButtons.push(b);
    return b;
  }

  private addJacks(ports: readonly PortSpec[], name: string, width: number): void {
    for (const dir of ['in', 'out'] as const) {
      const side = ports.filter((p) => p.dir === dir);
      side.forEach((p, i) => {
        const stereo = p.channels === 2;
        const jack = el('button', `rig-jack rig-jack--${dir}`);
        jack.classList.toggle('rig-jack--stereo', stereo);
        jack.type = 'button';
        jack.dataset.port = p.id;
        const what = `${name}, ${dir === 'in' ? 'input' : 'output'} ${p.label}`;
        jack.setAttribute('aria-label', stereo ? `${what}, stereo` : what);
        // As `jackPosition` in the graph's geometry has it.
        const y = NODE_HEADER + JACK_SPACING * (i + 0.5);
        jack.style.left = `${dir === 'in' ? 0 : width}px`;
        jack.style.top = `${y}px`;
        jack.append(el('span', 'rig-plug'));
        this.element.append(jack);
        this.jacks.set(p.id, jack);
        if (side.length > 1) {
          const label = el('span', `rig-jack-label rig-jack-label--${dir}`);
          label.textContent = p.label;
          label.style.top = `${y}px`;
          this.element.append(label);
        }
      });
    }
  }

  update(node: GraphNode, state: FaceState): void {
    const e = this.element;
    e.style.transform = `translate(${node.x}px, ${node.y}px)`;
    e.classList.toggle('is-selected', state.selected);
    e.classList.toggle('is-unplugged', !state.live);
    e.classList.toggle('is-bypassed', node.bypass || state.off);
    e.classList.toggle('is-dry', this.dry && node.params.mix === 0);
    const head = e.querySelector<HTMLElement>('.rig-head');
    if (head) head.title = state.live ? '' : UNPLUGGED_NOTE;
    for (const b of this.bypassButtons) {
      b.setAttribute('aria-pressed', String(!node.bypass));
      b.title = bypassNote(node.bypass);
    }
    this.freezeButton?.setAttribute('aria-pressed', String(node.bypass));
    this.freezeButton?.classList.toggle('active', node.bypass);
    for (const [name, show] of this.controls) {
      const v = node.params[name];
      if (v !== undefined) show(v);
    }
  }
}
