// The rig view: the canvas with its toolbar and inspector, in place of the amp's knobs.

import './rig.css';

import type { AmpEngine } from '../audio/types';
import {
  endInfo,
  graphFromDocument,
  graphToDocument,
  GRID,
  intersects,
  isHidden,
  isMissing,
  itemRect,
  type End,
  type Graph,
  type GraphDocument,
  type Point,
  type Rect,
} from '../graph';
import { NAM_PREFIX, type ModelInfo, type ModelLibrary } from '../models/types';
import { CABINET_CUSTOM } from '../params';
import { SOUND_FILES, type Sample, type Samples } from '../samples/library';
import { el } from '../ui/knob';
import { AddMenu, type MenuEntry, type MenuPlace } from './add-menu';
import { Analyzers } from './analyzers';
import { RigCanvas } from './canvas';
import {
  defaultRig,
  isNam,
  namType,
  rigCatalogue,
  usesCustomIr,
  usesLostSample,
  withoutCustomIr,
  withoutLostSamples,
} from './catalogue';
import { RigEditor } from './editor';
import { button, CATEGORY_NAMES, describe, hasCab, Inspector, type LaneLibrary } from './inspector';
import { JackMenu } from './jack-menu';
import { Loopers } from './looper';
import { PLAYER, Players, sampleOf } from './player';
import { RigLink, type RigEngine } from './link';
import { loadInterfaceDbu, loadRig, saveInterfaceDbu, saveRig, type RigStore } from './store';

export { configRigStore, storageRigStore } from './store';

export interface RigOptions {
  engine: RigEngine & Pick<AmpEngine, 'onTaps' | 'sampleRate' | 'nodeAction' | 'running'>;
  /** Where the rig is kept between visits. */
  store: RigStore;
  /** The amp's settings, for the default rig. */
  params: () => readonly number[];
  say: (message: string, isError?: boolean) => void;
  lanes: LaneLibrary;
  models: ModelLibrary;
  samples: Samples;
}

/**
 * How a preset opened: in full, without a NAM model it uses (which is not in the library),
 * without the custom impulse response it uses (none is loaded), without a sound file that a
 * sample player had, or not at all, because there is no usable rig in it.
 */
export type Opened = 'ok' | 'no-model' | 'no-ir' | 'no-sample' | 'broken';

const SAVE_MS = 300;

const CATEGORIES = Object.keys(CATEGORY_NAMES) as (keyof typeof CATEGORY_NAMES)[];

export class Rig {
  readonly element = el('section', 'rig');
  private readonly cat = rigCatalogue();
  private readonly editor: RigEditor;
  private readonly canvas: RigCanvas;
  private readonly menu = new AddMenu();
  private readonly library: LaneLibrary;
  private readonly modelLibrary: ModelLibrary;
  /** The NAM models in the library, as last listed. */
  private models: ModelInfo[] = [];
  private readonly inspector: Inspector;
  private readonly link: RigLink;
  private readonly filePicker = el('input');
  private readonly samples: Samples;
  private readonly soundPicker = el('input');
  /** The sample player that a sound file is chosen for. */
  private soundFor = '';
  private readonly say: RigOptions['say'];
  private readonly isRunning: () => boolean;
  /** Whether an impulse response is loaded. */
  private hasIr = false;
  /** Brings the view up to date with the editor and the saved lanes. */
  private readonly refresh: () => void;

  constructor(opts: RigOptions) {
    const { engine, store, say } = opts;
    this.library = opts.lanes;
    this.modelLibrary = opts.models;
    this.samples = opts.samples;
    this.isRunning = () => engine.running;
    this.say = say;
    const stored = loadRig(store, this.cat);
    const editor = new RigEditor(
      this.cat,
      withoutLostSamples(
        withoutCustomIr(stored ?? defaultRig(this.cat, opts.params())),
        this.hasSample,
      ),
    );
    this.editor = editor;
    const analyzers = new Analyzers(() => engine.sampleRate());
    const loopers = new Loopers((node, action) => {
      engine.nodeAction(node, action);
    });
    const players = new Players(this.samples, {
      play: (node) => {
        this.playSample(node);
      },
      stop: (node) => {
        this.samples.stop(node);
      },
      choose: (node, key, playing) => {
        editor.setConfig(node, 'sample', key);
        if (playing) this.playSample(node);
      },
      open: (node) => {
        this.soundFor = node;
        this.soundPicker.click();
      },
    });
    engine.onTaps = (taps) => {
      analyzers.hear(taps);
      loopers.hear(taps);
      players.hear(taps);
    };
    this.canvas = new RigCanvas(editor, analyzers, loopers, players);
    let interfaceDbu = loadInterfaceDbu(store);
    const inspector = new Inspector(
      editor,
      this.library,
      {
        info: (id) => this.models.find((m) => m.id === id),
        interfaceDbu: () => interfaceDbu,
        setInterfaceDbu: (dbu) => {
          interfaceDbu = dbu;
          saveInterfaceDbu(store, dbu);
        },
      },
      (id) => loopers.hasLoop(id),
    );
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
      this.openMenu({ x: r.left, y: r.bottom + 4 }, null, null, add);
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
    this.menu.onClose = () => {
      this.canvas.letGo();
    };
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
    const sounds = this.soundPicker;
    sounds.type = 'file';
    sounds.accept = SOUND_FILES;
    sounds.hidden = true;
    sounds.setAttribute('aria-label', 'Sound file');
    sounds.addEventListener('change', () => {
      const file = sounds.files?.[0];
      sounds.value = '';
      if (file) void this.addSound(file, this.soundFor);
    });
    const jackMenu = new JackMenu();
    this.canvas.onJack = (lane, jack, screen, opener) => {
      const l = editor.graph.lanes[lane];
      const j = l?.jacks.find((x) => x.id === jack);
      if (!l || !j) return;
      jackMenu.open(screen, opener, {
        what: `${l.name}, ${j.dir === 'in' ? 'input' : 'output'} ${j.label}`,
        label: j.label,
        rename: (label) => {
          editor.renameJack(lane, jack, label);
        },
        remove: () => {
          editor.removeJack(lane, jack);
        },
      });
    };
    this.element.append(
      toolbar,
      this.canvas.element,
      inspector.element,
      this.menu.element,
      jackMenu.element,
      picker,
      sounds,
    );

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
        saveRig(store, editor.graph);
      }, SAVE_MS);
    };
    editor.onMessage = say;
    editor.adapt = (g) => {
      if (usesLostSample(g, this.hasSample)) {
        say('This plays a sound file that is not here: load it in the sample player.');
        g = withoutLostSamples(g, this.hasSample);
      }
      if (this.hasIr || !usesCustomIr(g)) return g;
      say('This uses a custom IR: load one in the Cabinet menu.');
      return withoutCustomIr(g);
    };
    this.canvas.onAdd = (at, screen, plug) => {
      // Beside the end of a cable, on the side it runs to.
      const role = plug && endInfo(editor.graph, editor.cat, plug)?.role;
      const side = role === 'sink' ? 'left' : 'right';
      this.openMenu(plug ? { ...screen, side } : screen, at, plug);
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

  // ── Samples ──────────────────────────────────────────────

  private readonly hasSample = (key: string) => this.samples.find(key) !== undefined;

  private playSample(node: string): void {
    const n = this.editor.graph.nodes[node];
    if (n?.type !== PLAYER) return;
    this.samples.play(node, sampleOf(n)).catch((err: unknown) => {
      this.say(`Could not play the sample: ${messageOf(err)}`, true);
    });
  }

  /**
   * Plays a sound file in the sample player `node`; or else in the selected one, the first, or a
   * new one.
   */
  async addSound(file: File, node?: string): Promise<void> {
    let sample: Sample;
    try {
      sample = await this.samples.addFile(file);
    } catch (err) {
      this.say(`Could not load ${file.name}: ${messageOf(err)}`, true);
      return;
    }
    const { editor } = this;
    const players = () => Object.values(editor.graph.nodes).filter((n) => n.type === PLAYER);
    const before = players();
    let player =
      before.find((n) => n.id === node) ??
      before.find((n) => editor.selection.nodes.has(n.id)) ??
      before[0];
    if (!player) {
      editor.addNode(PLAYER, this.freeSpot());
      player = players()[0];
    }
    if (!player) return;
    editor.setConfig(player.id, 'sample', sample.key);
    if (this.isRunning()) this.playSample(player.id);
    this.say(`Sample loaded: ${sample.name}`);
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
    const lostSample = usesLostSample(g, this.hasSample);
    this.editor.replace(withoutLostSamples(lostIr ? withoutCustomIr(g) : g, this.hasSample));
    this.canvas.fit();
    const lostModel = Object.values(g.nodes).some((n) => isNam(n.type) && isMissing(this.cat, n));
    return lostModel ? 'no-model' : lostIr ? 'no-ir' : lostSample ? 'no-sample' : 'ok';
  }

  // ── The menu of nodes to add ─────────────────────────────

  /**
   * Opens the menu at a point of the window, to add something at `at` in the rig (or where there
   * is room). `plug` is the jack of the new cable in the user's hand, if there is one. What does
   * not fit that cable, or else the selected one, is left out.
   */
  private openMenu(
    place: MenuPlace,
    at: Point | null,
    plug: End | null = null,
    opener?: HTMLElement,
  ): void {
    const spot = () => at ?? this.freeSpot();
    const entries = [
      ...this.nodeEntries(plug, spot),
      ...this.laneEntries(plug, spot),
      ...(plug ? [] : this.fileEntries()),
      ...this.modelEntries(plug, spot),
    ];
    const onCable = plug !== null || this.editor.selection.cable !== null;
    const none = onCable ? 'Nothing that fits the cable' : 'Nothing found';
    this.menu.open(entries, place, { none, opener });
  }

  /** The built-in nodes. */
  private nodeEntries(plug: End | null, spot: () => Point): MenuEntry[] {
    return CATEGORIES.flatMap((category) =>
      this.cat
        .inCategory(category)
        .filter((d) => !isNam(d.key) && this.editor.fitsNode(d.key, plug))
        .map((d) => ({
          category: CATEGORY_NAMES[category],
          name: d.label,
          run: () => {
            this.editor.addNode(d.key, spot(), plug);
          },
        })),
    );
  }

  /** An empty lane, and the ones saved by now. */
  private laneEntries(plug: End | null, spot: () => Point): MenuEntry[] {
    const { editor, library } = this;
    const entries: MenuEntry[] = [];
    if (editor.fitsLane(plug)) {
      entries.push({
        category: 'Lane',
        name: 'New lane',
        run: () => {
          editor.addLane(spot(), plug);
        },
      });
    }
    for (const { name, lane } of library.list()) {
      if (!editor.fitsLane(plug, lane)) continue;
      entries.push({
        category: 'Lane',
        name,
        run: () => {
          if (!editor.addStoredLane(lane, spot(), plug)) {
            this.say(`Could not add ${name}: there is no usable lane in it.`, true);
          }
        },
        forget: {
          what: `saved lane ${name}`,
          run: () => {
            library.remove(name);
            this.refresh();
          },
        },
      });
    }
    return entries;
  }

  /** The NAM models in the library. */
  private modelEntries(plug: End | null, spot: () => Point): MenuEntry[] {
    const { editor, cat } = this;
    return CATEGORIES.flatMap((category) =>
      this.models
        .filter((m) => {
          const key = NAM_PREFIX + m.id;
          return cat.get(key)?.category === category && editor.fitsNode(key, plug);
        })
        .map((m): MenuEntry => ({
          category: `NAM ${CATEGORY_NAMES[category]}`,
          name: m.name,
          title: `${m.name}: ${describe(m)}`,
          run: () => {
            editor.addNode(NAM_PREFIX + m.id, spot(), plug);
          },
          ...(this.modelLibrary.remove && {
            forget: { what: `NAM model ${m.name}`, run: () => void this.removeModel(m) },
          }),
        })),
    );
  }

  /** What brings NAM models into the library. */
  private fileEntries(): MenuEntry[] {
    const category = 'NAM';
    const load: MenuEntry = {
      category,
      name: 'Load a file…',
      run: () => {
        this.filePicker.click();
      },
    };
    const { folder } = this.modelLibrary;
    // With a cable selected, the model goes into it; the folder is for another time.
    if (!folder || this.editor.selection.cable !== null) return [load];
    const open: MenuEntry = {
      category,
      name: 'Open the folder',
      title: folder.path(),
      run: () => {
        folder.open().catch((err: unknown) => {
          this.say(messageOf(err), true);
        });
      },
    };
    const choose: MenuEntry = {
      category,
      name: 'Choose another folder…',
      run: () => {
        void (async () => {
          try {
            if (!(await folder.choose())) return;
            await this.listModels();
            this.say(`NAM models: ${this.models.length} in ${folder.path()}`);
          } catch (err) {
            this.say(messageOf(err), true);
          }
        })();
      },
    };
    return [load, open, choose];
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
