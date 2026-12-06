// The rig view: the canvas with its toolbar and inspector, in place of the amp's knobs.

import './rig.css';

import {
  graphFromDocument,
  graphToDocument,
  GRID,
  itemsInRect,
  type Graph,
  type GraphDocument,
  type Point,
} from '../graph';
import { CABINET_CUSTOM } from '../params';
import { el } from '../ui/knob';
import { RigCanvas } from './canvas';
import { defaultRig, rigCatalogue, usesCustomIr, withoutCustomIr } from './catalogue';
import { RigEditor } from './editor';
import { button, CATEGORY_NAMES, Inspector } from './inspector';
import { RigLink, type RigEngine } from './link';
import { loadRig, saveRig } from './store';

export interface RigOptions {
  engine: RigEngine;
  storage: Storage | undefined;
  /** The amp's settings, for the default rig. */
  params: () => readonly number[];
  say: (message: string, isError?: boolean) => void;
}

/**
 * How a preset opened: in full, without the custom impulse response it uses (none is loaded),
 * or not at all, because there is no usable rig in it.
 */
export type Opened = 'ok' | 'no-ir' | 'broken';

const SAVE_MS = 300;

export class Rig {
  readonly element = el('section', 'rig');
  private readonly cat = rigCatalogue();
  private readonly editor: RigEditor;
  private readonly canvas: RigCanvas;
  private readonly menu = el('div', 'rig-menu');
  /** Where the menu adds a node; null for the middle of the view. */
  private addAt: Point | null = null;
  /** Whether an impulse response is loaded. */
  private hasIr = false;

  constructor(opts: RigOptions) {
    const { engine, storage, say } = opts;
    const stored = loadRig(storage, this.cat);
    const editor = new RigEditor(
      this.cat,
      withoutCustomIr(stored ?? defaultRig(this.cat, opts.params())),
    );
    this.editor = editor;
    this.canvas = new RigCanvas(editor);
    const inspector = new Inspector(editor);
    const link = new RigLink(engine, this.cat, (message) => {
      say(`The engine refused this rig: ${message}`, true);
    });

    const undo = button('UNDO', () => {
      editor.undo();
    });
    const redo = button('REDO', () => {
      editor.redo();
    });
    const zoom = el('span', 'rig-zoom');
    this.canvas.onZoom = (z) => {
      zoom.textContent = `${Math.round(z * 100)} %`;
    };
    const zoomOut = button('−', () => {
      this.canvas.zoomBy(1 / 1.2);
    });
    zoomOut.setAttribute('aria-label', 'Zoom out');
    const zoomIn = button('+', () => {
      this.canvas.zoomBy(1.2);
    });
    zoomIn.setAttribute('aria-label', 'Zoom in');
    const add = button('+ ADD', () => {
      const r = add.getBoundingClientRect();
      this.openMenu(null, { x: r.left, y: r.bottom + 4 });
    });
    const toolbar = el('div', 'rig-toolbar');
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', 'Rig tools');
    toolbar.append(
      add,
      button('TIDY UP', () => {
        editor.tidy();
        this.canvas.fit();
      }),
      undo,
      redo,
      button('DEFAULT RIG', () => {
        editor.replace(withoutCustomIr(defaultRig(this.cat, opts.params())));
        this.canvas.fit();
        say('Back to the default rig. Undo brings yours back.');
      }),
      el('span', 'rig-space'),
      zoomOut,
      zoom,
      zoomIn,
      button('FIT', () => {
        this.canvas.fit();
      }),
    );
    this.buildMenu();
    this.element.setAttribute('aria-label', 'Rig');
    this.element.append(toolbar, this.canvas.element, inspector.element, this.menu);

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let known = editor.graph;
    const refresh = () => {
      undo.disabled = !editor.canUndo;
      redo.disabled = !editor.canRedo;
      this.canvas.render();
      inspector.render();
    };
    editor.onChange = () => {
      refresh();
      if (editor.graph === known) return; // only the selection changed
      known = editor.graph;
      link.update(known);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveRig(storage, editor.graph);
      }, SAVE_MS);
    };
    editor.onMessage = say;
    this.canvas.onAdd = (at, screen) => {
      this.openMenu(at, screen);
    };
    refresh();
    link.update(editor.graph);
  }

  /**
   * An impulse response was loaded: the selected cabinets play it, or all of them if none is
   * selected.
   */
  useCustomIr(): void {
    this.hasIr = true;
    this.canvas.setCustomIr(true);
    const { graph: g, selection } = this.editor;
    const cabs = Object.values(g.nodes).filter((n) => n.type === 'cab');
    const chosen = cabs.filter((n) => selection.nodes.has(n.id));
    for (const n of chosen.length > 0 ? chosen : cabs) {
      this.editor.setParam(n.id, 'cabinet', CABINET_CUSTOM);
    }
    this.editor.seal();
  }

  // ── Presets ──────────────────────────────────────────────

  /** The rig as a preset stores it; null if there is nothing in it. */
  toPreset(): GraphDocument | null {
    const g = this.editor.graph;
    return Object.keys(g.nodes).length > 0 ? graphToDocument(g) : null;
  }

  /** Opens a stored rig in place of this one (undo brings it back). */
  openRig(stored: object): Opened {
    return this.open(graphFromDocument(stored, this.cat));
  }

  /** Opens an amp preset: the default rig with the amp's knobs where `params` has them. */
  openAmp(params: readonly number[]): Opened {
    return this.open(defaultRig(this.cat, params));
  }

  private open(g: Graph): Opened {
    if (Object.keys(g.nodes).length === 0) return 'broken';
    const lostIr = !this.hasIr && usesCustomIr(g);
    this.editor.replace(lostIr ? withoutCustomIr(g) : g);
    this.canvas.fit();
    return lostIr ? 'no-ir' : 'ok';
  }

  // ── The menu of nodes to add ─────────────────────────────

  private buildMenu(): void {
    this.menu.popover = 'auto';
    this.menu.setAttribute('role', 'group');
    this.menu.setAttribute('aria-label', 'Add a node');
    for (const [category, name] of Object.entries(CATEGORY_NAMES)) {
      const types = this.cat.all().filter((d) => d.category === category);
      if (types.length === 0) continue;
      const head = el('div', 'rig-menu-head');
      head.textContent = name;
      this.menu.append(head);
      for (const d of types) {
        const item = el('button', 'rig-menu-item');
        item.type = 'button';
        item.textContent = d.label;
        item.addEventListener('click', () => {
          this.menu.hidePopover();
          this.editor.addNode(d.key, this.addAt ?? this.freeSpot());
          this.canvas.keepInFrame();
        });
        this.menu.append(item);
      }
    }
  }

  private openMenu(at: Point | null, screen: Point): void {
    this.addAt = at;
    this.menu.showPopover();
    const { width, height } = this.menu.getBoundingClientRect();
    const fit = (v: number, size: number, room: number) =>
      Math.max(8, Math.min(v, room - size - 8));
    this.menu.style.left = `${fit(screen.x, width, window.innerWidth)}px`;
    this.menu.style.top = `${fit(screen.y, height, window.innerHeight)}px`;
    this.menu.querySelector('button')?.focus();
  }

  /** A place for a node near the middle of the view, below whatever is there. */
  private freeSpot(): Point {
    const { x, y } = this.canvas.centre();
    const size = { w: 240, h: 180 };
    for (let dy = 0; dy < 100 * GRID; dy += 2 * GRID) {
      const at = { x: x - size.w / 2, y: y - size.h / 2 + dy };
      const box = { ...at, ...size };
      if (itemsInRect(this.editor.graph, this.cat, box).nodes.length === 0) return at;
    }
    return { x, y };
  }
}
