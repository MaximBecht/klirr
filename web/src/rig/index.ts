// The rig view: the canvas with its toolbar and inspector, in place of the amp's knobs.

import './rig.css';

import {
  graphFromDocument,
  graphToDocument,
  GRID,
  intersects,
  isHidden,
  isMissing,
  itemRect,
  type Graph,
  type GraphDocument,
  type Point,
  type Rect,
} from '../graph';
import { NAM_PREFIX, type ModelInfo, type ModelLibrary } from '../models/types';
import { CABINET_CUSTOM } from '../params';
import { el } from '../ui/knob';
import { RigCanvas } from './canvas';
import {
  defaultRig,
  isNam,
  namType,
  rigCatalogue,
  usesCustomIr,
  withoutCustomIr,
} from './catalogue';
import { RigEditor } from './editor';
import { button, CATEGORY_NAMES, describe, hasCab, Inspector, type LaneLibrary } from './inspector';
import { RigLink, type RigEngine } from './link';
import { loadInterfaceDbu, loadRig, saveInterfaceDbu, saveRig } from './store';

export interface RigOptions {
  engine: RigEngine;
  storage: Storage | undefined;
  /** The amp's settings, for the default rig. */
  params: () => readonly number[];
  say: (message: string, isError?: boolean) => void;
  lanes: LaneLibrary;
  models: ModelLibrary;
}

/**
 * How a preset opened: in full, without a NAM model it uses (which is not in the library),
 * without the custom impulse response it uses (none is loaded), or not at all, because there
 * is no usable rig in it.
 */
export type Opened = 'ok' | 'no-model' | 'no-ir' | 'broken';

const SAVE_MS = 300;
/** With more models than this, the menu has a search field. */
const SEARCH_FROM = 8;

export class Rig {
  readonly element = el('section', 'rig');
  private readonly cat = rigCatalogue();
  private readonly editor: RigEditor;
  private readonly canvas: RigCanvas;
  private readonly menu = el('div', 'rig-menu');
  private readonly library: LaneLibrary;
  private readonly modelLibrary: ModelLibrary;
  /** The NAM models in the library, as last listed. */
  private models: ModelInfo[] = [];
  private readonly inspector: Inspector;
  private readonly link: RigLink;
  private readonly filePicker = el('input');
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
    this.modelLibrary = opts.models;
    this.say = say;
    const stored = loadRig(storage, this.cat);
    const editor = new RigEditor(
      this.cat,
      withoutCustomIr(stored ?? defaultRig(this.cat, opts.params())),
    );
    this.editor = editor;
    this.canvas = new RigCanvas(editor);
    let interfaceDbu = loadInterfaceDbu(storage);
    const inspector = new Inspector(editor, this.library, {
      info: (id) => this.models.find((m) => m.id === id),
      interfaceDbu: () => interfaceDbu,
      setInterfaceDbu: (dbu) => {
        interfaceDbu = dbu;
        saveInterfaceDbu(storage, dbu);
      },
    });
    this.inspector = inspector;
    const link = new RigLink({
      engine,
      cat: this.cat,
      loadModel: (id) => this.modelLibrary.load(id),
      onError: (message) => {
        say(`The engine refused this rig: ${message}`, true);
      },
      onModelError: (id, message) => {
        const name = this.models.find((m) => m.id === id)?.name ?? id;
        say(`Could not load the NAM model ${name}: ${message}`, true);
        inspector.rebuild();
        this.refresh();
      },
    });
    this.link = link;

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
    const picker = this.filePicker;
    picker.type = 'file';
    picker.accept = '.nam';
    picker.multiple = true;
    picker.hidden = true;
    picker.setAttribute('aria-label', 'NAM model files');
    picker.addEventListener('change', () => {
      const files = [...(picker.files ?? [])];
      picker.value = '';
      void this.addModels(files);
    });
    this.element.append(toolbar, this.canvas.element, inspector.element, this.menu, picker);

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
    // A rig with models waits for the list of them: it would be cut off where they are.
    if (!Object.values(editor.graph.nodes).some((n) => isNam(n.type))) link.update(editor.graph);
    void this.listModels();
    // Another tab may add models, or the user puts files into the folder.
    window.addEventListener('focus', () => void this.listModels());
  }

  // ── NAM models ───────────────────────────────────────────

  /** Looks what is in the model library, for the menus and the missing nodes. */
  private async listModels(): Promise<void> {
    let models = this.models;
    try {
      models = await this.modelLibrary.list();
    } catch (err) {
      this.say(`Could not read the NAM models: ${messageOf(err)}`, true);
    }
    if (JSON.stringify(models) !== JSON.stringify(this.models)) {
      for (const m of this.models) this.cat.unregister(NAM_PREFIX + m.id);
      for (const m of models) this.cat.register(namType(m));
      this.models = models;
      this.inspector.rebuild();
      this.refresh();
    }
    this.link.update(this.editor.graph);
  }

  /** Adds `.nam` files to the model library. One alone goes into the rig as well. */
  async addModels(files: readonly File[]): Promise<void> {
    const added: ModelInfo[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        added.push(await this.modelLibrary.add(file.name, await file.arrayBuffer()));
      } catch (err) {
        failed.push(`${file.name}: ${messageOf(err)}`);
      }
    }
    if (added.length > 0) await this.listModels();
    const [model] = added;
    if (model && files.length === 1) this.useModel(model);

    const said: string[] = [];
    if (added.length > 0 && files.length > 1) said.push(`NAM models added: ${added.length}.`);
    const [first, ...more] = failed;
    if (first !== undefined) {
      const rest = more.length > 0 ? ` (and ${more.length} more)` : '';
      said.push(`Could not load ${first}${rest}`);
    }
    if (said.length > 0) this.say(said.join(' '), failed.length > 0);
  }

  /** Plays a model: in the selected node, if that is of its kind, else in a new one. */
  private useModel(model: ModelInfo): void {
    const { editor, cat } = this;
    const key = NAM_PREFIX + model.id;
    const nodes = Object.values(editor.graph.nodes);
    const [selected] = editor.selectedItems.length === 1 ? editor.selectedItems : [];
    const node = nodes.find((n) => n.id === selected);
    const category = node && cat.get(node.type)?.category;
    if (nodes.some((n) => n.type === key)) {
      // The one that was missing.
    } else if (node && category !== undefined && category === cat.get(key)?.category) {
      editor.switchType(node.id, key);
    } else {
      editor.addNode(key, this.freeSpot());
    }
    const note = hasCab(model) ? '. It has its cabinet in it: bypass yours' : '';
    this.say(`NAM model loaded: ${model.name}${note}`);
  }

  private async removeModel(model: ModelInfo): Promise<void> {
    try {
      await this.modelLibrary.remove?.(model.id);
    } catch (err) {
      this.say(`Could not delete ${model.name}: ${messageOf(err)}`, true);
      return;
    }
    await this.listModels();
    this.say(`NAM model deleted: ${model.name}`);
  }

  /** The NAM models' part of the menu. */
  private buildModelMenu(): void {
    this.menu.append(
      menuHead('NAM models'),
      this.menuAction('Load a file…', () => {
        this.filePicker.click();
      }),
    );
    const { folder } = this.modelLibrary;
    if (!folder) return;
    const open = this.menuAction('Open the folder', () => {
      folder.open().catch((err: unknown) => {
        this.say(messageOf(err), true);
      });
    });
    open.title = folder.path();
    const choose = this.menuAction('Choose another folder…', () => {
      void (async () => {
        try {
          if (!(await folder.choose())) return;
          await this.listModels();
          this.say(`NAM models: ${this.models.length} in ${folder.path()}`);
        } catch (err) {
          this.say(messageOf(err), true);
        }
      })();
    });
    this.menu.append(open, choose);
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
    const lostModel = Object.values(g.nodes).some((n) => isNam(n.type) && isMissing(this.cat, n));
    return lostModel ? 'no-model' : lostIr ? 'no-ir' : 'ok';
  }

  // ── The menu of nodes to add ─────────────────────────────

  /** Fills the menu: the node types, and the lanes saved by now. */
  private buildMenu(): void {
    this.menu.replaceChildren();
    if (this.models.length > SEARCH_FROM) this.menu.append(this.searchField());
    for (const [category, name] of Object.entries(CATEGORY_NAMES)) {
      const types = this.cat.all().filter((d) => d.category === category);
      if (types.length === 0) continue;
      this.menu.append(menuHead(name));
      for (const d of types) {
        const item = this.menuItem(d.label, (at) => {
          this.editor.addNode(d.key, at);
        });
        const model = this.models.find((m) => NAM_PREFIX + m.id === d.key);
        if (!model) {
          this.menu.append(item);
          continue;
        }
        item.title = `${model.name}: ${describe(model)}`;
        const row = el('div', 'rig-menu-row');
        row.append(item);
        if (this.modelLibrary.remove) {
          row.append(
            this.forgetButton(`NAM model ${model.name}`, () => {
              row.remove();
              void this.removeModel(model);
            }),
          );
        }
        this.menu.append(row);
      }
    }
    this.buildModelMenu();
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
      const forget = this.forgetButton(`saved lane ${saved.name}`, () => {
        this.library.remove(saved.name);
        row.remove();
        this.refresh();
      });
      row.append(add, forget);
      this.menu.append(row);
    }
  }

  private menuItem(text: string, add: (at: Point) => void): HTMLButtonElement {
    return this.menuAction(text, () => {
      add(this.addAt ?? this.freeSpot());
    });
  }

  private menuAction(text: string, act: () => void): HTMLButtonElement {
    const item = el('button', 'rig-menu-item');
    item.type = 'button';
    item.textContent = text;
    item.addEventListener('click', () => {
      this.menu.hidePopover();
      act();
    });
    return item;
  }

  /** Narrows the menu down to what has the typed text in its name. Enter takes the first. */
  private searchField(): HTMLInputElement {
    const search = el('input', 'text-input rig-menu-search');
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search the menu');
    search.addEventListener('input', () => {
      const text = search.value.trim().toLowerCase();
      for (const e of this.menu.children) {
        if (!(e instanceof HTMLElement) || e === search) continue;
        const name = e.querySelector('button') ?? e;
        const found = !e.classList.contains('rig-menu-head') && has(name, text);
        e.hidden = text !== '' && !found;
      }
    });
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const items = [...this.menu.querySelectorAll<HTMLElement>('.rig-menu-item')];
      items.find((i) => i.offsetParent !== null)?.click();
    });
    return search;
  }

  /** Deletes something (`what` it is, with its name), on the second click. */
  private forgetButton(what: string, forget: () => void): HTMLButtonElement {
    const b = el('button', 'rig-menu-item rig-menu-forget');
    b.type = 'button';
    let armed = false;
    const arm = (on: boolean) => {
      armed = on;
      b.textContent = on ? 'SURE?' : '×';
      b.setAttribute('aria-label', `${on ? 'Really delete' : 'Delete'} ${what}`);
    };
    arm(false);
    b.title = `Delete ${what}`;
    b.addEventListener('blur', () => {
      arm(false);
    });
    b.addEventListener('click', () => {
      if (!armed) {
        arm(true);
        return;
      }
      forget();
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
    this.menu.querySelector<HTMLElement>('input, button')?.focus();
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

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function has(e: HTMLElement, text: string): boolean {
  return e.textContent.toLowerCase().includes(text);
}

function menuHead(text: string): HTMLElement {
  const head = el('div', 'rig-menu-head');
  head.textContent = text;
  return head;
}
