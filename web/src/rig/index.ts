// The rig view: the canvas with its toolbar and inspector, in place of the amp's knobs.

import './rig.css';

import {
  graphFromDocument,
  graphToDocument,
  GRID,
  intersects,
  isHidden,
  itemRect,
  type Graph,
  type GraphDocument,
  type Point,
  type Rect,
} from '../graph';
import { CABINET_CUSTOM } from '../params';
import { el } from '../ui/knob';
import { RigCanvas } from './canvas';
import { defaultRig, rigCatalogue, usesCustomIr, withoutCustomIr } from './catalogue';
import { RigEditor } from './editor';
import { button, CATEGORY_NAMES, Inspector, type LaneLibrary } from './inspector';
import { RigLink, type RigEngine } from './link';
import { loadRig, saveRig } from './store';

export interface RigOptions {
  engine: RigEngine;
  storage: Storage | undefined;
  /** The amp's settings, for the default rig. */
  params: () => readonly number[];
  say: (message: string, isError?: boolean) => void;
  lanes: LaneLibrary;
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
  private readonly library: LaneLibrary;
  private readonly say: RigOptions['say'];
  /** Where the menu adds a node; null for the middle of the view. */
  private addAt: Point | null = null;
  /** Whether an impulse response is loaded. */
  private hasIr = false;
  /** Brings the view up to date with the editor and the saved lanes. */
  private readonly refresh: () => void;

  constructor(opts: RigOptions) {
    const { engine, storage, say } = opts;
    this.library = opts.lanes;
    this.say = say;
    const stored = loadRig(storage, this.cat);
    const editor = new RigEditor(
      this.cat,
      withoutCustomIr(stored ?? defaultRig(this.cat, opts.params())),
    );
    this.editor = editor;
    this.canvas = new RigCanvas(editor);
    const inspector = new Inspector(editor, this.library);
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
    this.menu.popover = 'auto';
    this.menu.setAttribute('role', 'group');
    this.menu.setAttribute('aria-label', 'Add a node');
    this.element.setAttribute('aria-label', 'Rig');
    this.element.append(toolbar, this.canvas.element, inspector.element, this.menu);

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let known = editor.graph;
    this.refresh = () => {
      undo.disabled = !editor.canUndo;
      redo.disabled = !editor.canRedo;
      this.canvas.render();
      inspector.render();
    };
    editor.onChange = () => {
      this.refresh();
      if (editor.graph === known) return; // only the selection changed
      known = editor.graph;
      this.canvas.keepInFrame();
      link.update(known);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveRig(storage, editor.graph);
      }, SAVE_MS);
    };
    editor.onMessage = say;
    editor.adapt = (g) => {
      if (this.hasIr || !usesCustomIr(g)) return g;
      say('This uses a custom IR: load one in the Cabinet menu.');
      return withoutCustomIr(g);
    };
    this.canvas.onAdd = (at, screen) => {
      this.openMenu(at, screen);
    };
    this.refresh();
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

  /** Fills the menu: the node types, and the lanes saved by now. */
  private buildMenu(): void {
    this.menu.replaceChildren();
    for (const [category, name] of Object.entries(CATEGORY_NAMES)) {
      const types = this.cat.all().filter((d) => d.category === category);
      if (types.length === 0) continue;
      this.menu.append(menuHead(name));
      for (const d of types) {
        this.menu.append(
          this.menuItem(d.label, (at) => {
            this.editor.addNode(d.key, at);
          }),
        );
      }
    }
    this.menu.append(
      menuHead('Lanes'),
      this.menuItem('New lane', (at) => {
        this.editor.addLane(at);
      }),
    );
    for (const saved of this.library.list()) {
      const row = el('div', 'rig-menu-row');
      const add = this.menuItem(saved.name, (at) => {
        if (!this.editor.addStoredLane(saved.lane, at)) {
          this.say(`Could not add ${saved.name}: there is no usable lane in it.`, true);
        }
      });
      row.append(add, this.forgetButton(saved.name, row));
      this.menu.append(row);
    }
  }

  private menuItem(text: string, add: (at: Point) => void): HTMLButtonElement {
    const item = el('button', 'rig-menu-item');
    item.type = 'button';
    item.textContent = text;
    item.addEventListener('click', () => {
      this.menu.hidePopover();
      add(this.addAt ?? this.freeSpot());
    });
    return item;
  }

  /** Deletes a saved lane, on the second click. */
  private forgetButton(name: string, row: HTMLElement): HTMLButtonElement {
    const b = el('button', 'rig-menu-item rig-menu-forget');
    b.type = 'button';
    let armed = false;
    const arm = (on: boolean) => {
      armed = on;
      b.textContent = on ? 'SURE?' : '×';
      b.setAttribute('aria-label', `${on ? 'Really delete' : 'Delete'} saved lane ${name}`);
    };
    arm(false);
    b.title = 'Delete this saved lane';
    b.addEventListener('blur', () => {
      arm(false);
    });
    b.addEventListener('click', () => {
      if (!armed) {
        arm(true);
        return;
      }
      this.library.remove(name);
      row.remove();
      this.refresh();
      this.menu.querySelector('button')?.focus();
    });
    return b;
  }

  private openMenu(at: Point | null, screen: Point): void {
    this.addAt = at;
    this.buildMenu();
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
      if (!this.isTaken({ ...at, ...size })) return at;
    }
    return { x, y };
  }

  private isTaken(box: Rect): boolean {
    const { graph: g } = this.editor;
    return [...Object.keys(g.nodes), ...Object.keys(g.lanes)].some((id) => {
      const r = isHidden(g, id) ? null : itemRect(g, this.cat, id);
      return r !== null && intersects(r, box);
    });
  }
}

function menuHead(text: string): HTMLElement {
  const head = el('div', 'rig-menu-head');
  head.textContent = text;
  return head;
}
