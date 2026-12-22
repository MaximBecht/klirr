// The rig view: the canvas with its toolbar and inspector, in place of the amp's knobs.

import './rig.css';

import {
  assetKey,
  builtInId,
  filesOf,
  listAssets,
  settingOf,
  type Asset,
  type AssetKind,
  type StoredPreset,
} from '../assets/library';
import { AssetPanel, ASSET_TYPE } from '../assets/panel';
import { trackOf } from '../assets/preview';
import {
  guessKind,
  soundKey,
  type SoundFile,
  type SoundKind,
  type SoundStore,
} from '../assets/sounds';
import { changeTags, type TagChange } from '../assets/tags';
import { checkIr } from '../audio/ir';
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
  MAX_JACK_LABEL,
  MAX_LANE_NAME,
  type Catalogue,
  type End,
  type Graph,
  type GraphDocument,
  type Point,
  type Rect,
} from '../graph';
import { describe, hasCab, NAM_PREFIX, type ModelInfo, type ModelLibrary } from '../models/types';
import { CABINET_CUSTOM, CABINET_NAMES } from '../params';
import { SOUND_FILES, type Samples } from '../samples/library';
import { readSound } from '../samples/sound';
import type { AudioPlayerOptions } from '../ui/audio-player';
import type { CommandId } from '../ui/commands';
import { isElement, isField } from '../ui/dom';
import { el } from '../ui/knob';
import type { Metronome } from '../ui/metronome-panel';
import type { Shortcuts } from '../ui/shortcuts';
import type { Tuner } from '../ui/tuner-panel';
import { AddMenu, type MenuEntry, type MenuPlace } from './add-menu';
import { Analyzers } from './analyzers';
import { builtInLanes, builtInRigs, type BuiltInLane, type BuiltInRig } from './built-in';
import { Cabinets } from './cabinet';
import { RigCanvas, type Spot } from './canvas';
import { ContextMenu } from './context-menu';
import { MenuBar } from './menu-bar';
import { rigMenus } from './rig-menus';
import {
  CAB,
  defaultRig,
  isNam,
  namType,
  NODE_ABOUT,
  rigCatalogue,
  usesLostIr,
  usesLostSample,
  withoutUnnamedIr,
} from './catalogue';
import { Dock } from './dock';
import { RigEditor } from './editor';
import { gestureBar, showGestures } from './gestures';
import { PresetGallery } from './gallery';
import type { PresetEntry } from './gallery-filter';
import { CATEGORY_NAMES, Inspector, INTERFACE_DBU, type LaneLibrary } from './inspector';
import { itemMenu } from './item-menu';
import { JackMenu } from './jack-menu';
import { Loopers } from './looper';
import { miniature } from './miniature';
import { PLAYER, Players, sampleOf } from './player';
import { RigLink, type RigEngine } from './link';
import {
  loadHints,
  loadInterfaceDbu,
  loadLayout,
  loadPresetView,
  loadPreviewVolume,
  loadRig,
  loadTags,
  loadTourSeen,
  saveHints,
  saveInterfaceDbu,
  saveLayout,
  savePresetView,
  savePreviewVolume,
  saveRig,
  saveTags,
  saveTourSeen,
  type RigStore,
} from './store';
import type { PresetChange, PresetNotes } from '../presets';
import { toolButton } from './tool-button';
import { Tour } from './tour';
import { tourStops } from './tour-stops';

export { describeGestures } from './gestures';
export { configRigStore, storageRigStore } from './store';

export interface RigOptions {
  engine: RigEngine &
    Pick<AmpEngine, 'onTaps' | 'sampleRate' | 'nodeAction' | 'running' | 'loadIr'>;
  /** Where the rig is kept between visits. */
  store: RigStore;
  /** The amp's settings, for the default rig. */
  params: () => readonly number[];
  say: (message: string, isError?: boolean) => void;
  /** What is in the panel of the tuner. */
  tuner: Pick<Tuner, 'element' | 'opened' | 'setView'>;
  /** What is in the panel of the metronome, and the lamp on its button. */
  metronome: Pick<Metronome, 'element' | 'lamp'>;
  /** Opens the setting for the level that the audio interface clips at. */
  askInterfaceDbu: () => void;
  lanes: LaneLibrary;
  presets: PresetLibrary;
  models: ModelLibrary;
  /** The user's impulse responses and samples. */
  sounds: SoundStore;
  samples: Samples;
  /** Hears the keys, and knows which are for what. */
  shortcuts: Shortcuts;
  /** Where the library's player is heard, and what may keep it from that. */
  preview: Pick<AudioPlayerOptions, 'device' | 'trouble'>;
  /** Shows a file in its folder: a sound of a kind, or a NAM model. Only where there is one. */
  reveal?: ((kind: SoundKind | null, id: string) => Promise<void>) | undefined;
}

/** The saved presets, which the rig does not keep itself. */
export interface PresetLibrary {
  list: () => readonly (StoredPreset & PresetNotes)[];
  /** Opens one, and says so; whether it could be opened. */
  open: (kind: StoredPreset['kind'], name: string) => boolean;
  /** None of them is on the canvas any more, but something that comes with Klirr. */
  leave: () => void;
  /** Shows and hides the gallery. */
  showGallery: (visible: boolean) => void;
  remove: (kind: StoredPreset['kind'], name: string) => void;
  /** Changes what is kept with one. Returns what is wrong with that, or null. */
  change: (kind: StoredPreset['kind'], name: string, change: PresetChange) => string | null;
  /** The favourites among what comes with Klirr, by id. */
  favourites: () => readonly string[];
  setFavourite: (id: string, isFavourite: boolean) => void;
}

/** What to do with files that are added to the library. */
export interface AddOptions {
  /** What sound files are for; if it is not said, that is guessed. */
  kind?: SoundKind | undefined;
  /** Whether one file alone goes into the rig as well; it does unless this is false. */
  use?: boolean;
  /** The node it is for. */
  node?: string | null | undefined;
  /** The missing file that is wanted. */
  wanted?: Asset | undefined;
}

/** Where something is put: into a node, or else at a place, or (with neither) where it fits. */
type Target = Partial<Spot>;

/**
 * How a preset opened: in full, without a file it uses that is not in the library (a NAM model, an
 * impulse response, a sample), or not at all, because there is no usable rig in it.
 */
export type Opened = 'ok' | 'no-model' | 'no-ir' | 'no-sample' | 'broken';

type ModelAsset = Pick<Asset, 'id' | 'name'> & { kind: 'nam' };

const modelAsset = ({ id, name }: ModelInfo): ModelAsset => ({ kind: 'nam', id, name });

/** What is said to be deleted. */
const DELETED: Readonly<Record<Exclude<AssetKind, 'preset' | 'lane'>, string>> = {
  nam: 'NAM model',
  ir: 'Cabinet IR',
  sample: 'Sample',
};

/** The default rig among the presets that come with Klirr. */
const DEFAULT_RIG = 'klirr:default';
/** What the picture of the default rig is drawn from; an amp preset has the same. */
const DEFAULT_SOURCE = {};

const SAVE_MS = 300;

/** How much one press of a zoom button zooms. */
const ZOOM_STEP = 1.2;

const CATEGORIES = Object.keys(CATEGORY_NAMES) as (keyof typeof CATEGORY_NAMES)[];

export class Rig {
  readonly element = el('section', 'rig');
  /** The window of the presets. */
  readonly gallery: PresetGallery;
  /** The rig's menus, for the row above it. */
  readonly menus: MenuBar;
  private readonly cat = rigCatalogue();
  private readonly editor: RigEditor;
  private readonly canvas: RigCanvas;
  /** The canvas, and what lies on it. */
  private readonly view = el('div', 'rig-view');
  /** The lower edge of the canvas: what the app has to say, and the zoom at its end. */
  private readonly foot = el('div', 'rig-toast-place rig-foot');
  private readonly toolbar = el('div', 'rig-toolbar');
  private readonly menu = new AddMenu();
  private readonly library: LaneLibrary;
  private readonly modelLibrary: ModelLibrary;
  /** The NAM models in the library, as last listed. */
  private models: ModelInfo[] = [];
  private readonly inspector: Inspector;
  private readonly link: RigLink;
  /** Asks for NAM models. */
  private readonly modelPicker: HTMLInputElement;
  private readonly samples: Samples;
  private readonly soundStore: SoundStore;
  /** The impulse responses and samples in the library, as last listed. */
  private sounds: SoundFile[] = [];
  private readonly cabinets: Cabinets;
  private readonly presets: PresetLibrary;
  /** What comes with Klirr. */
  private readonly builtIn: { lanes: BuiltInLane[]; rigs: BuiltInRig[] };
  private readonly params: RigOptions['params'];
  private readonly store: RigStore;
  /** See `interfaceDbu`. */
  private level: number | null;
  private readonly shortcuts: Shortcuts;
  /** The line of hints below the canvas. */
  private readonly gestures = gestureBar();
  private readonly players: Players;
  private readonly tour: Tour;
  /** Whether this is the first visit: no rig was kept, and the tour was not seen. */
  private readonly isNew: boolean;
  /** The rig as a preset in the gallery has it, while that is only listened to. */
  private tried: Graph | null = null;
  /** The preset that was opened last, and the rig it was then. */
  private opened: { id: string; graph: Graph } | null = null;
  private readonly panel: AssetPanel;
  /** The library, the inspector, the tuner and the metronome, beside the canvas. */
  private readonly dock: Dock;
  /** What the panel shows, or would. */
  private assets: Asset[] = [];
  /** The last listing of the library: one waits for the other. */
  private listing: Promise<void> = Promise.resolve();
  private readonly say: RigOptions['say'];
  private readonly isRunning: () => boolean;
  /** Brings the view up to date with the editor and the saved lanes. */
  private readonly refresh: () => void;

  constructor(opts: RigOptions) {
    const { engine, store, say, shortcuts } = opts;
    this.shortcuts = shortcuts;
    this.library = opts.lanes;
    this.modelLibrary = opts.models;
    this.samples = opts.samples;
    this.soundStore = opts.sounds;
    this.presets = opts.presets;
    this.isRunning = () => engine.running;
    this.say = say;
    this.builtIn = { lanes: builtInLanes(this.cat), rigs: builtInRigs(this.cat) };
    const stored = loadRig(store, this.cat);
    this.params = opts.params;
    this.isNew = stored === null && !loadTourSeen(store);
    this.tour = new Tour(() => {
      saveTourSeen(store);
      this.canvas.fit();
    });
    this.gallery = new PresetGallery(
      {
        open: (id) => {
          if (this.openCard(id)) this.presets.showGallery(false);
        },
        listen: (id) => {
          this.listen(id);
        },
        stop: () => {
          const [node] = this.playerIds();
          if (node !== undefined) this.samples.stop(...this.playingWith(node));
        },
        remove: (id) => {
          this.presets.remove(kindOf(id), nameOf(id));
        },
        edit: (id, name, tags) => this.presets.change(kindOf(id), nameOf(id), { name, tags }),
        setFavourite: (id, favourite) => {
          if (id.startsWith('klirr:')) this.presets.setFavourite(id, favourite);
          else this.presets.change(kindOf(id), nameOf(id), { favourite });
        },
        draw: (source) => {
          const isDefault = source === DEFAULT_SOURCE;
          const g = isDefault
            ? defaultRig(this.cat, this.params())
            : graphFromDocument(source, this.cat);
          return miniature(g, this.cat);
        },
        keepView: (view) => {
          savePresetView(store, view);
        },
      },
      loadPresetView(store),
    );
    const editor = new RigEditor(
      this.cat,
      withoutUnnamedIr(stored ?? defaultRig(this.cat, opts.params())),
    );
    this.editor = editor;
    const analyzers = new Analyzers(() => engine.sampleRate());
    const loopers = new Loopers((node, action) => {
      engine.nodeAction([node], action);
    });
    /** What the next file is chosen for: a node, or a missing file. */
    let asked: AddOptions = {};
    const pickerFor = (label: string, accept: string, more: Partial<HTMLInputElement> = {}) => {
      const input = el('input');
      Object.assign(input, { type: 'file', accept, hidden: true, ...more });
      input.setAttribute('aria-label', label);
      input.addEventListener('change', () => {
        const files = [...(input.files ?? [])];
        input.value = '';
        const options = asked;
        asked = {};
        if (files.length > 0) void this.addFiles(files, { ...kinds.get(input), ...options });
      });
      return input;
    };
    const ask = (picker: HTMLInputElement, options: AddOptions = {}) => {
      asked = options;
      picker.click();
    };
    const picker = pickerFor('NAM model files', '.nam', { multiple: true });
    this.modelPicker = picker;
    const samplePicker = pickerFor('Sound file', SOUND_FILES);
    const irPicker = pickerFor('Impulse response file', SOUND_FILES);
    const anyPicker = pickerFor('Files for the library', `.nam,${SOUND_FILES}`, { multiple: true });
    const kinds = new Map<HTMLInputElement, AddOptions>([
      [samplePicker, { kind: 'sample' }],
      [irPicker, { kind: 'ir' }],
      [anyPicker, { use: false }],
    ]);
    const players = new Players(this.samples, {
      play: (node) => {
        this.playSample(node);
      },
      stop: (node) => {
        this.samples.stop(...this.playingWith(node));
      },
      choose: (node, key, playing) => {
        const file = this.sounds.find((f) => f.kind === 'sample' && soundKey(f) === key);
        editor.assign(node, { sample: key, fileName: file?.name ?? '' });
        if (playing) this.playSample(node);
      },
      open: (node) => {
        ask(samplePicker, { node });
      },
    });
    this.players = players;
    const cabinets = new Cabinets({
      choose: (node, cabinet) => {
        this.setCabinet(node, cabinet);
      },
      open: (node) => {
        ask(irPicker, { node });
      },
    });
    this.cabinets = cabinets;
    engine.onTaps = (taps) => {
      analyzers.hear(taps);
      loopers.hear(taps);
      players.hear(taps);
      this.gallery.setPlaying(players.playing);
    };
    this.canvas = new RigCanvas(editor, analyzers, loopers, players, cabinets);
    this.store = store;
    this.level = loadInterfaceDbu(store);
    const inspector = new Inspector(
      editor,
      this.library,
      {
        info: (id) => this.models.find((m) => m.id === id),
        interfaceDbu: () => this.level,
        askInterfaceDbu: opts.askInterfaceDbu,
      },
      (id) => loopers.hasLoop(id),
      shortcuts,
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
      hasIr: this.hasIr,
      loadIr: async (key) => {
        const file = this.irOf(key);
        if (!file) throw new Error('its file is not here');
        await engine.loadIr(key, await this.soundStore.read(file));
      },
      onIrError: (key, message) => {
        say(`Could not load the cabinet IR ${this.irOf(key)?.name ?? key}: ${message}`, true);
      },
    });
    this.link = link;
    const { folder } = this.modelLibrary;
    const { reveal } = opts;
    const panel = new AssetPanel({
      use: (asset) => {
        this.use(asset);
      },
      addFiles: (wanted) => {
        const kind = wanted?.kind ?? panel.kind;
        ask(anyPicker, { kind: kind === 'ir' || kind === 'sample' ? kind : undefined, wanted });
      },
      canRemove: (asset) => this.canRemove(asset),
      remove: (asset) => void this.remove(asset),
      canReveal: ({ kind, place }) =>
        reveal !== undefined && place === 'here' && kind !== 'preset' && kind !== 'lane',
      reveal: ({ kind, id }) => {
        const sound = kind === 'ir' || kind === 'sample' ? kind : null;
        reveal?.(sound, id).catch((err: unknown) => {
          say(messageOf(err), true);
        });
      },
      tag: (assets, change) => {
        this.tag(assets.map(assetKey), change);
      },
      track: (asset) =>
        trackOf(asset, {
          file: ({ kind, id }) => this.sounds.find((f) => f.kind === kind && f.id === id),
          read: (file) => this.soundStore.read(file),
          riff: (key) => this.samples.riff(key),
        }),
      player: {
        ...opts.preview,
        volume: loadPreviewVolume(store),
        onVolume: (volume) => {
          savePreviewVolume(store, volume);
        },
      },
      folder: folder && {
        path: () => folder.path(),
        open: () => {
          this.openFolder();
        },
        choose: () => void this.chooseFolder(),
      },
    });
    this.panel = panel;
    // Before the canvas, as the Tab key would otherwise have to go through the whole rig first.
    this.view.append(this.foot, this.canvas.element);
    const { metronome, tuner } = opts;
    const dock = new Dock(
      this.view,
      {
        library: {
          title: 'Library',
          content: panel.element,
          onShow: () => {
            this.showLibrary();
          },
          onView: (view) => {
            panel.setView(view);
          },
        },
        inspector: { title: 'Inspector', content: inspector.element },
        tuner: {
          title: 'Tuner',
          content: tuner.element,
          onView: (view) => {
            tuner.setView(view);
          },
        },
        metronome: { title: 'Metronome', content: metronome.element },
      },
      loadLayout(store),
      {
        keep: (layout) => {
          saveLayout(store, layout);
        },
        say,
        join: (view) => {
          shortcuts.listenTo(view);
          this.canvas.listenTo(view);
          this.takeDrops(view);
          view.addEventListener('focus', () => void this.listFiles());
        },
      },
    );
    this.dock = dock;
    // A browser asks for files only in the window where the user clicked.
    panel.element.append(anyPicker);
    const toggleLibrary = () => {
      if (dock.toggle('library')) panel.focus();
    };
    const toggleInspector = () => {
      dock.toggle('inspector');
    };
    const toggleTuner = () => {
      const isNew = !dock.isShown('tuner');
      if (dock.toggle('tuner') && isNew) tuner.opened();
    };
    const toggleMetronome = () => {
      dock.toggle('metronome');
    };
    const libraryButton = toolButton('library', 'LIBRARY', toggleLibrary, {
      title: 'NAM models, cabinets, samples, presets and lanes',
    });
    dock.setToggle('library', libraryButton);
    const inspectorButton = toolButton('inspector', 'INSPECTOR', toggleInspector, {
      title: 'The settings of what is selected, with exact values',
    });
    dock.setToggle('inspector', inspectorButton);
    const tunerButton = toolButton('tuner', 'TUNER', toggleTuner, {
      title: 'Names the note you play, and keeps the amp silent meanwhile',
    });
    dock.setToggle('tuner', tunerButton);
    const metronomeButton = toolButton('metronome', 'METRONOME', toggleMetronome, {
      title: 'Clicks in time. It goes on while its panel is closed.',
    });
    metronomeButton.append(metronome.lamp);
    dock.setToggle('metronome', metronomeButton);

    const iconOnly = true;
    const undo = toolButton(
      'undo',
      'UNDO',
      () => {
        editor.undo();
      },
      { iconOnly, title: 'Undo' },
    );
    const redo = toolButton(
      'redo',
      'REDO',
      () => {
        editor.redo();
      },
      { iconOnly, title: 'Redo' },
    );
    const zoom = el('span', 'rig-zoom');
    this.canvas.onZoom = (z) => {
      zoom.textContent = `${Math.round(z * 100)} %`;
    };
    const zoomButton = (name: 'add' | 'remove', text: string, by: number) =>
      toolButton(
        name,
        text,
        () => {
          this.canvas.zoomBy(by);
        },
        { iconOnly, title: `${text} (scroll)` },
      );
    const fit = toolButton(
      'fit',
      'FIT',
      () => {
        this.canvas.fit();
      },
      { iconOnly, title: 'Show the whole rig' },
    );
    const viewTools = el('div', 'rig-view-tools');
    viewTools.setAttribute('role', 'group');
    viewTools.setAttribute('aria-label', 'Zoom');
    viewTools.append(
      zoomButton('remove', 'Zoom out', 1 / ZOOM_STEP),
      zoom,
      zoomButton('add', 'Zoom in', ZOOM_STEP),
      fit,
    );
    this.foot.append(viewTools);
    this.canvas.keepClear(viewTools);
    const tidy = () => {
      editor.tidy();
      this.canvas.fit();
    };
    const openAdd = () => {
      const r = add.getBoundingClientRect();
      this.openMenu({ x: r.left, y: r.bottom + 4 }, null, null, add);
    };
    const add = toolButton('add', 'ADD', openAdd, {
      title: 'Pedals, amps, cabinets and lanes. A right click on the canvas does the same.',
    });
    // The icon is the plus of its name.
    add.setAttribute('aria-label', '+ ADD');
    add.classList.add('rig-add');
    const showGallery = () => {
      opts.presets.showGallery(true);
    };
    const presets = toolButton('presets', 'PRESETS', showGallery, {
      title: 'Whole rigs to listen to and open, and the ones you saved',
    });
    presets.classList.add('rig-presets');
    const { toolbar } = this;
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', 'Rig tools');
    toolbar.append(
      presets,
      libraryButton,
      inspectorButton,
      tunerButton,
      metronomeButton,
      el('span', 'rig-between'),
      add,
      undo,
      redo,
    );
    const keysOf = (id: CommandId) => shortcuts.labelOf(id);
    const fitRig = () => {
      this.canvas.fit();
    };
    this.menus = new MenuBar(
      rigMenus(editor, keysOf, {
        showPresets: showGallery,
        add: openAdd,
        tidy,
        zoom: (by) => {
          this.canvas.zoomBy(by === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP);
        },
        fit: fitRig,
        panels: [
          {
            id: 'library',
            name: 'Library',
            isShown: () => dock.isShown('library'),
            toggle: toggleLibrary,
          },
          {
            id: 'inspector',
            name: 'Inspector',
            isShown: () => dock.isShown('inspector'),
            toggle: toggleInspector,
          },
          {
            id: 'tuner',
            name: 'Tuner',
            isShown: () => dock.isShown('tuner'),
            toggle: toggleTuner,
          },
          {
            id: 'metronome',
            name: 'Metronome',
            isShown: () => dock.isShown('metronome'),
            toggle: toggleMetronome,
          },
        ],
      }),
    );
    /** What was typed into a field counts, before the field goes. */
    const leaving = (target: EventTarget | null) => {
      if (isField(target)) target.blur();
    };
    shortcuts.provide({
      library: toggleLibrary,
      inspector: toggleInspector,
      tuner: toggleTuner,
      metronome: toggleMetronome,
      undo: () => {
        editor.undo();
      },
      redo: () => {
        editor.redo();
      },
      selectAll: () => {
        editor.selectAll();
      },
      duplicate: () => {
        editor.duplicate();
      },
      delete: () => {
        editor.removeSelected();
      },
      group: (target) => {
        leaving(target);
        editor.group();
      },
      ungroup: (target) => {
        leaving(target);
        editor.ungroup();
      },
      add: () => {
        // It may be asked for in the window of a panel.
        window.focus();
        openAdd();
      },
      tidy,
      zoomIn: () => {
        this.canvas.zoomBy(ZOOM_STEP);
      },
      zoomOut: () => {
        this.canvas.zoomBy(1 / ZOOM_STEP);
      },
      fit: fitRig,
    });
    shortcuts.mark(libraryButton, 'library');
    shortcuts.mark(inspectorButton, 'inspector');
    shortcuts.mark(tunerButton, 'tuner');
    shortcuts.mark(metronomeButton, 'metronome');
    shortcuts.mark(presets, 'presets');
    shortcuts.mark(add, 'add');
    shortcuts.mark(undo, 'undo');
    shortcuts.mark(redo, 'redo');
    shortcuts.mark(fit, 'fit');
    this.menu.onClose = () => {
      this.canvas.letGo();
    };
    this.element.setAttribute('aria-label', 'Rig');
    const jackMenu = new JackMenu();
    this.canvas.onJack = (lane, jack, screen, opener) => {
      const l = editor.graph.lanes[lane];
      const j = l?.jacks.find((x) => x.id === jack);
      if (!l || !j) return;
      jackMenu.open(screen, opener, {
        what: `${l.name}, ${j.dir === 'in' ? 'input' : 'output'} ${j.label}`,
        field: 'Jack name',
        label: j.label,
        max: MAX_JACK_LABEL,
        rename: (label) => {
          editor.renameJack(lane, jack, label);
        },
        remove: () => {
          editor.removeJack(lane, jack);
        },
      });
    };
    const contextMenu = new ContextMenu();
    this.canvas.onItems = (screen, origin) => {
      const { label, groups } = itemMenu(editor, this.library, keysOf, {
        copy: () => this.copy(),
        save: ({ id, name }) => {
          this.library.save(name, editor.storedLane(id));
          this.refresh();
        },
        selectMore: () => {
          this.canvas.selectMore();
        },
        rename: ({ id, name }) => {
          jackMenu.open(
            screen,
            { focus: origin.back },
            {
              what: `Rename lane ${name}`,
              field: 'Lane name',
              label: name,
              max: MAX_LANE_NAME,
              rename: (to) => {
                editor.renameLane(id, to);
              },
            },
          );
        },
      });
      contextMenu.open(screen, label, groups, origin);
    };
    this.element.append(
      toolbar,
      dock.element,
      this.gestures,
      this.menu.element,
      jackMenu.element,
      contextMenu.element,
      this.menus.element,
      picker,
      samplePicker,
      irPicker,
    );
    this.gestures.hidden = !loadHints(store);
    showGestures(this.gestures, shortcuts);
    shortcuts.onChange(() => {
      showGestures(this.gestures, shortcuts);
      this.menus.showKeys();
      contextMenu.showKeys();
      inspector.rebuild();
    });
    this.bindDrop();

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let known = editor.graph;
    let files = '';
    this.refresh = () => {
      undo.disabled = !editor.canUndo;
      redo.disabled = !editor.canRedo;
      this.canvas.render();
      inspector.render();
      const now = JSON.stringify(this.filesInRig());
      if (now === files) return;
      files = now;
      this.showLibrary();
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
      const what = usesLostIr(g, this.hasIr)
        ? 'a cabinet IR'
        : usesLostSample(g, this.hasSample)
          ? 'a sound file'
          : null;
      if (what !== null) say(`This plays ${what} that is not here: add its file to the library.`);
      return withoutUnnamedIr(g);
    };
    this.canvas.onAdd = (at, screen, plug) => {
      // Beside the end of a cable, on the side it runs to.
      const role = plug && endInfo(editor.graph, editor.cat, plug)?.role;
      const side = role === 'sink' ? 'left' : 'right';
      this.openMenu(plug ? { ...screen, side } : screen, at, plug);
    };
    this.refresh();
    // A rig with files waits for the list of them: it would play without them at first.
    if (this.filesInRig().every((f) => f.kind === 'sample')) link.update(editor.graph);
    void this.listFiles();
    // Another tab may add files, or the user puts some into the folder.
    window.addEventListener('focus', () => void this.listFiles());
  }

  /** Puts the buttons that start and stop the sound in front of the rig's own. */
  holdTransport(transport: Element): void {
    this.toolbar.prepend(transport, el('span', 'rig-between'));
  }

  /** Shows the app's status line on the lower edge of the canvas. */
  holdStatus(status: HTMLElement): void {
    status.classList.add('rig-toast');
    this.foot.prepend(status);
    this.dock.setStatus(status);
  }

  // ── What the app's settings set ──────────────────────────

  /** The input level (dBu) the user's audio interface clips at; null if they have not said. */
  get interfaceDbu(): number | null {
    return this.level;
  }

  setInterfaceDbu(dbu: number | null): void {
    const { min, max } = INTERFACE_DBU;
    this.level = dbu === null ? null : Math.min(max, Math.max(min, dbu));
    saveInterfaceDbu(this.store, this.level);
    this.inspector.rebuild();
  }

  /** Whether the line of hints is shown below the canvas. */
  get hints(): boolean {
    return !this.gestures.hidden;
  }

  showHints(visible: boolean): void {
    this.gestures.hidden = !visible;
    saveHints(this.store, visible);
  }

  /** Puts the panels back where they were at first. */
  resetLayout(): void {
    this.dock.reset();
  }

  /** The folder the library is in; null if it is not in one. */
  get libraryFolder(): string | null {
    return this.modelLibrary.folder?.path() ?? null;
  }

  // ── The library ──────────────────────────────────────────

  private readonly irOf = (key: string) =>
    this.sounds.find((f) => f.kind === 'ir' && soundKey(f) === key);
  private readonly hasIr = (key: string) => this.irOf(key) !== undefined;
  private readonly hasSample = (key: string) => this.samples.find(key) !== undefined;

  private filesInRig() {
    return filesOf(Object.values(this.editor.graph.nodes));
  }

  /** Looks what files are in the library, for the menus and the nodes that miss theirs. */
  private listFiles(): Promise<void> {
    this.listing = this.listing.then(() => this.readFiles());
    return this.listing;
  }

  private async readFiles(): Promise<void> {
    let { models, sounds } = this;
    try {
      models = await this.modelLibrary.list();
    } catch (err) {
      this.say(`Could not read the NAM models: ${messageOf(err)}`, true);
    }
    try {
      // After the models: they are in the same folder, if they are in one.
      sounds = await this.soundStore.list();
    } catch (err) {
      this.say(`Could not read the sound files: ${messageOf(err)}`, true);
    }
    const hasModels = JSON.stringify(models) !== JSON.stringify(this.models);
    const hasSounds = JSON.stringify(sounds) !== JSON.stringify(this.sounds);
    if (hasModels) {
      for (const m of this.models) this.cat.unregister(NAM_PREFIX + m.id);
      for (const m of models) this.cat.register(namType(m));
      this.models = models;
      this.inspector.rebuild();
      this.refresh();
    }
    if (hasSounds) {
      this.sounds = sounds;
      this.samples.setFiles(
        sounds
          .filter((f) => f.kind === 'sample')
          .map((f) => ({
            key: soundKey(f),
            name: f.name,
            load: async () => readSound(new Blob([await this.soundStore.read(f)])),
          })),
      );
      this.cabinets.setIrs(
        sounds.filter((f) => f.kind === 'ir'),
        this.editor.graph,
      );
    }
    this.link.update(this.editor.graph);
    if (hasModels || hasSounds) this.showLibrary();
  }

  /** Brings the library up to date, if it is open. Call it when presets or lanes have changed. */
  showLibrary(): void {
    if (!this.dock.isShown('library')) return;
    this.assets = listAssets({
      models: this.models,
      sounds: this.sounds,
      riffs: this.samples.riffs,
      presets: this.presets.list(),
      lanes: this.library.list(),
      builtIn: this.builtIn,
      rig: this.filesInRig(),
      tags: loadTags(this.store),
      favourites: this.presets.favourites(),
    });
    this.panel.show(this.assets);
  }

  /** Stops what is listened to in the library. */
  stopPreview(): void {
    this.panel.stopPlayer();
  }

  /** Changes the tags of the assets with these keys. */
  private tag(keys: readonly string[], change: TagChange): void {
    // As they are stored now: another tab may have changed some.
    const tags = changeTags(
      loadTags(this.store),
      keys,
      change,
      this.assets.flatMap((a) => a.tags),
    );
    if (!saveTags(this.store, tags)) {
      this.say('Could not keep the tags: storage is full or turned off.', true);
    }
    this.showLibrary();
  }

  /**
   * Adds files to the library: NAM models, impulse responses and samples. One alone goes into the
   * rig as well, unless it is only to be kept, or the rig was missing it.
   */
  async addFiles(files: readonly File[], opts: AddOptions = {}): Promise<void> {
    const added: Pick<Asset, 'kind' | 'id' | 'name'>[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        // A file from another window has other bytes: the desktop app would not know them as such.
        const own = new File([file], file.name, { type: file.type });
        added.push(await this.addFile(own, opts.kind));
      } catch (err) {
        failed.push(`${file.name}: ${messageOf(err)}`);
      }
    }
    const [one] = added;
    const said: string[] = [];
    if (one) {
      const wasMissing = this.isMissingInRig(one);
      await this.listFiles();
      const { wanted } = opts;
      if (this.dock.isShown('library')) this.panel.reveal(one);
      if (wanted && !added.some((a) => a.kind === wanted.kind && a.id === wanted.id)) {
        said.push(`Added to the library, but this is another file than ${wanted.name}.`);
      } else if (files.length > 1) {
        said.push(
          `Added to the library: ${added.length} ${added.length === 1 ? 'file' : 'files'}.`,
        );
      } else if (opts.use === false) {
        said.push(`Added to the library: ${one.name}`);
      } else {
        said.push(this.useFile({ ...one, place: 'here' }, { node: opts.node ?? null }, wasMissing));
      }
    }
    const [first, ...more] = failed;
    if (first !== undefined) {
      const rest = more.length > 0 ? ` (and ${more.length} more)` : '';
      said.push(`Could not load ${first}${rest}`);
    }
    if (said.length > 0) this.say(said.join(' '), failed.length > 0);
  }

  /** Adds a file, if it is one that can be played. */
  private async addFile(file: File, kind?: SoundKind): Promise<ModelAsset | SoundFile> {
    const bytes = await file.arrayBuffer();
    if (/\.nam$/i.test(file.name)) {
      return modelAsset(await this.modelLibrary.add(file.name, bytes));
    }
    const use = kind ?? guessKind(file.name, bytes);
    if (use === 'ir') await checkIr(bytes);
    else await readSound(file);
    return this.soundStore.add(use, file.name, bytes);
  }

  private isMissingInRig({ kind, id }: Pick<Asset, 'kind' | 'id'>): boolean {
    const isHere =
      kind === 'nam'
        ? this.models.some((m) => m.id === id)
        : this.sounds.some((f) => f.kind === kind && f.id === id);
    return !isHere && this.filesInRig().some((f) => f.kind === kind && f.id === id);
  }

  /** Files that were dropped on this window, or on that of a panel. */
  dropFiles(files: readonly File[], e: MouseEvent, isHere = true): void {
    if (isElement(e.target) && e.target.closest('[data-panel="library"]')) {
      const { kind } = this.panel;
      const sound = kind === 'ir' || kind === 'sample' ? kind : undefined;
      void this.addFiles(files, { use: false, kind: sound });
      return;
    }
    // A point of another window is none of the canvas.
    const spot = isHere ? this.canvas.spotAt({ x: e.clientX, y: e.clientY }) : null;
    void this.addFiles(files, { node: spot?.node });
  }

  /** Takes files that are dropped on a panel's window; a browser would open them in it. */
  private takeDrops(view: Window): void {
    const { body } = view.document;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const mark = (visible: boolean) => {
      body.classList.toggle('is-receiving', visible);
    };
    view.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || (isField(e.target) && !hasFiles(e))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none';
      mark(hasFiles(e));
    });
    view.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) mark(false);
    });
    view.addEventListener('drop', (e) => {
      mark(false);
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dropFiles([...(e.dataTransfer?.files ?? [])], e, false);
    });
  }

  /** Takes what is dragged from the library onto the canvas. */
  private bindDrop(): void {
    const { element } = this.canvas;
    const isAsset = (e: DragEvent) => e.dataTransfer?.types.includes(ASSET_TYPE) ?? false;
    element.addEventListener('dragover', (e) => {
      if (!isAsset(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      element.classList.add('is-receiving');
    });
    element.addEventListener('dragleave', (e) => {
      if (e.relatedTarget instanceof Node && element.contains(e.relatedTarget)) return;
      element.classList.remove('is-receiving');
    });
    element.addEventListener('drop', (e) => {
      if (!isAsset(e)) return;
      e.preventDefault();
      element.classList.remove('is-receiving');
      const key = e.dataTransfer?.getData(ASSET_TYPE);
      const asset = this.assets.find((a) => assetKey(a) === key);
      const spot = this.canvas.spotAt({ x: e.clientX, y: e.clientY });
      if (!asset || !spot) return;
      // On a node it goes into that, or else, if it cannot, where it fits.
      this.use(asset, spot.node === null ? spot : { node: spot.node });
    });
  }

  /** Uses something of the library: in the rig, or in its place. */
  private use(asset: Asset, target: Target = {}): void {
    const { editor } = this;
    if (asset.place === 'missing') return;
    this.stopPreview();
    const isIt = (b: BuiltInLane) => asset.place === 'built-in' && builtInId(b) === asset.id;
    if (asset.kind === 'preset') {
      this.openCard(asset.id);
    } else if (asset.kind === 'lane') {
      const { lane } =
        this.builtIn.lanes.find(isIt) ?? this.library.list().find((l) => l.name === asset.id) ?? {};
      this.selectCable(target);
      if (lane && editor.addStoredLane(lane, target.at ?? this.freeSpot())) return;
      this.say(`Could not add ${asset.name}: there is no usable lane in it.`, true);
    } else {
      this.say(this.useFile(asset, target));
    }
  }

  /**
   * Plays a file of the library in the rig, or something built in, and gives what to say then.
   * What the rig was missing is in its place already.
   */
  private useFile(
    asset: Pick<Asset, 'kind' | 'id' | 'name' | 'place'>,
    target: Target,
    isInPlace = false,
  ): string {
    const { kind, id, name } = asset;
    if (kind === 'nam') {
      const model = this.models.find((m) => m.id === id);
      if (!model) return `Could not load ${name}: its file is gone`;
      if (!isInPlace) this.useModel(model, target);
      const note = hasCab(model) ? '. It has its cabinet in it: bypass yours' : '';
      return `NAM model loaded: ${name}${note}`;
    }
    const type = kind === 'ir' ? CAB : PLAYER;
    const node = isInPlace ? null : this.nodeFor(type, target);
    if (kind === 'ir') {
      const ir = this.irOf(soundKey({ id }));
      if (node !== null) this.setCabinet(node, ir ?? Number(id));
      return ir ? `Cabinet IR loaded: ${name}` : `Cabinet: ${CABINET_NAMES[Number(id)] ?? name}`;
    }
    if (node !== null) {
      const fileName = asset.place === 'built-in' ? '' : name;
      this.editor.assign(node, { sample: settingOf(asset), fileName });
      if (this.isRunning()) this.playSample(node);
    }
    return `Sample loaded: ${name}`;
  }

  /**
   * The node of this type to put a file into: `target`, or else the selected one, or the first;
   * a new one if there is none, or something is put on an empty place.
   */
  private nodeFor(type: string, target: Target): string | null {
    const { editor } = this;
    const nodes = Object.values(editor.graph.nodes).filter((n) => n.type === type);
    const there = target.at
      ? undefined
      : (nodes.find((n) => n.id === target.node) ??
        nodes.find((n) => editor.selection.nodes.has(n.id)) ??
        nodes[0]);
    if (there) return there.id;
    this.selectCable(target);
    return editor.addNode(type, target.at ?? this.freeSpot());
  }

  /** What is added goes into the cable that it was dropped on; anywhere else, into none. */
  private selectCable({ at, cable }: Target): void {
    if (!at) return;
    if (cable) this.editor.selectCable(cable);
    else this.editor.clearSelection();
  }

  private setCabinet(node: string, cabinet: number | SoundFile): void {
    if (typeof cabinet === 'number') {
      this.editor.assign(node, { ir: '', fileName: '' }, { cabinet });
    } else {
      const config = { ir: soundKey(cabinet), fileName: cabinet.name };
      this.editor.assign(node, config, { cabinet: CABINET_CUSTOM });
    }
  }

  /** Plays a model: in the target or the selected node, if that is of its kind, else in a new one. */
  private useModel(model: ModelInfo, target: Target): void {
    const { editor, cat } = this;
    const { nodes } = editor.graph;
    const key = NAM_PREFIX + model.id;
    const [selected] = editor.selectedItems.length === 1 ? editor.selectedItems : [];
    const fits = (id: string | null | undefined) => {
      const node = nodes[id ?? ''];
      const category = node && cat.get(node.type)?.category;
      return node && category !== undefined && category === cat.get(key)?.category ? node : null;
    };
    const node = target.at ? null : (fits(target.node) ?? fits(selected));
    const there = Object.values(nodes).find((n) => n.type === key);
    if (node) {
      if (node.type !== key) editor.switchType(node.id, key);
    } else if (there && !target.at) {
      editor.selectItems([there.id]);
    } else {
      this.selectCable(target);
      editor.addNode(key, target.at ?? this.freeSpot());
    }
  }

  /** A lane goes by its name: another one with this name is not to have its tags. */
  private forgetTags(key: string): void {
    const tags = new Map(loadTags(this.store));
    if (tags.delete(key)) saveTags(this.store, tags);
  }

  private canRemove({ kind, place }: Asset): boolean {
    if (place !== 'here') return false;
    if (kind === 'nam') return this.modelLibrary.remove !== undefined;
    return kind === 'preset' || kind === 'lane' || this.soundStore.remove !== undefined;
  }

  private async remove({ kind, id, name }: Pick<Asset, 'kind' | 'id' | 'name'>): Promise<void> {
    if (kind === 'preset') {
      this.presets.remove(kindOf(id), nameOf(id));
      return;
    }
    if (kind === 'lane') {
      this.forgetTags(assetKey({ kind, id }));
      this.library.remove(id);
      this.refresh();
      return;
    }
    try {
      if (kind === 'nam') {
        await this.modelLibrary.remove?.(id);
      } else {
        const file = this.sounds.find((f) => f.kind === kind && f.id === id);
        if (file) await this.soundStore.remove?.(file);
      }
    } catch (err) {
      this.say(`Could not delete ${name}: ${messageOf(err)}`, true);
      return;
    }
    await this.listFiles();
    this.say(`${DELETED[kind]} deleted: ${name}`);
  }

  /** Shows the library's folder in the file manager. */
  openFolder(): void {
    this.modelLibrary.folder?.open().catch((err: unknown) => {
      this.say(messageOf(err), true);
    });
  }

  /** Asks for another folder for the library. */
  async chooseFolder(): Promise<void> {
    const { folder } = this.modelLibrary;
    try {
      if (!folder || !(await folder.choose())) return;
      await this.listFiles();
      const n = this.models.length + this.sounds.length;
      this.say(`Library: ${n} ${n === 1 ? 'file' : 'files'} in ${folder.path()}`);
    } catch (err) {
      this.say(messageOf(err), true);
    }
  }

  /** The sample players, from the start of the rig on. */
  private playerIds(): string[] {
    const nodes = Object.values(this.editor.graph.nodes);
    return nodes.filter((n) => n.type === PLAYER).map((n) => n.id);
  }

  /** Plays what is in a sample player, along with the other parts of the piece that it is from. */
  private playSample(node: string): void {
    const { nodes } = this.editor.graph;
    const players = this.playingWith(node).flatMap((id) => {
      const n = nodes[id];
      return n ? [{ node: id, key: sampleOf(n) }] : [];
    });
    if (players.length === 0) return;
    this.samples.play(...players).catch((err: unknown) => {
      this.say(`Could not play the sample: ${messageOf(err)}`, true);
    });
  }

  /** A sample player, and those with other parts of the same piece: they start and stop as one. */
  private playingWith(node: string): string[] {
    const { nodes } = this.editor.graph;
    const n = nodes[node];
    if (n?.type !== PLAYER) return [];
    const key = sampleOf(n);
    const others = Object.values(nodes).filter(
      (o) => o.id !== node && o.type === PLAYER && this.samples.areParts(key, sampleOf(o)),
    );
    return [node, ...others.map((o) => o.id)];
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

  /** Opens a rig that comes with Klirr. */
  private openBuiltIn(b: BuiltInRig): void {
    this.openRig(b.rig);
    this.presets.leave();
    this.say(`${b.name}: press Play in it, or ENGAGE your guitar. Undo brings your rig back.`);
  }

  private openDefault(): void {
    this.open(defaultRig(this.cat, this.params()));
    this.presets.leave();
    this.say('Back to the default rig. Undo brings yours back.');
  }

  /** Notes which preset is on the canvas. */
  setPreset(id: string): void {
    this.opened = { id, graph: this.editor.graph };
    this.gallery.setCurrent(id);
  }

  /** A preset has another name, and so another id. */
  renamePreset(from: string, to: string): void {
    if (this.opened?.id === from) this.opened = { ...this.opened, id: to };
    this.gallery.renamed(from, to);
  }

  /** Brings the gallery up to date. */
  showPresets(): void {
    const { cat, opened } = this;
    const isThere = opened !== null && this.editor.isFrom(opened.graph);
    this.gallery.setCurrent(isThere ? opened.id : null);
    const favourites = new Set(this.presets.favourites());
    const entry = (
      p: Pick<PresetEntry, 'id' | 'name' | 'place' | 'source'> & Partial<PresetEntry>,
      nodes: readonly unknown[],
    ): PresetEntry => {
      const { style = '', note = '', tags = [] } = p;
      const types = nodes.map(typeOf);
      return {
        category: [style, note, ...tags].join(' '),
        style,
        note,
        tags,
        isFavourite: favourites.has(p.id),
        saved: 0,
        about: contents(types, cat),
        canListen: types.includes(PLAYER),
        ...p,
      };
    };
    const ofDefault = Object.values(defaultRig(cat, this.params()).nodes);
    const simple = entry(
      {
        id: DEFAULT_RIG,
        name: 'Default Rig',
        place: 'klirr',
        style: 'Basics',
        about: 'One amp and the essentials around it: the simplest place to start building',
        source: DEFAULT_SOURCE,
      },
      ofDefault,
    );
    const builtIn = this.builtIn.rigs.map(({ name, style, about, rig, ...b }) =>
      entry({ id: builtInId(b), name, place: 'klirr', style, about, source: rig }, rig.nodes),
    );
    const own = this.presets.list().map(({ kind, name, rig, tags = [], favourite, saved = 0 }) =>
      entry(
        {
          id: `${kind}:${name}`,
          name,
          place: 'own',
          note: kind === 'rig' ? '' : 'Amp preset',
          tags,
          isFavourite: favourite === true,
          saved,
          source: rig ?? DEFAULT_SOURCE,
        },
        rig ? nodesOf(rig) : ofDefault,
      ),
    );
    this.gallery.show([...own, simple, ...builtIn]);
    this.gallery.setPlaying(this.players.playing);
  }

  /** The gallery was closed: what is on the canvas now is there to stay. */
  keepTried(): void {
    this.tried = null;
  }

  /** Opens a preset of the gallery; whether that worked. */
  private openCard(id: string): boolean {
    const builtIn = this.builtIn.rigs.find((b) => builtInId(b) === id);
    if (builtIn) this.openBuiltIn(builtIn);
    else if (id === DEFAULT_RIG) this.openDefault();
    else if (!this.presets.open(kindOf(id), nameOf(id))) return false;
    this.setPreset(id);
    return true;
  }

  /** Opens a preset of the gallery and plays it; one after the other is one step to undo. */
  private listen(id: string): void {
    const isThere = this.opened?.id === id && this.opened.graph === this.editor.graph;
    if (!isThere && !this.openCard(id)) return;
    const [node] = this.playerIds();
    if (node !== undefined) this.playSample(node);
  }

  // ── The tour ─────────────────────────────────────────────

  /** Starts the tour if this is the first visit. */
  welcome(): void {
    if (this.isNew) this.startTour();
  }

  startTour(): void {
    const { cat, editor, canvas, players } = this;
    this.tour.start(
      tourStops({
        cat,
        graph: () => editor.graph,
        fit: () => {
          canvas.fit();
        },
        show: (id) => {
          canvas.show(id);
        },
        playing: () => players.playing,
        groupKeys: () => this.shortcuts.labelOf('group')?.text,
      }),
    );
  }

  private open(g: Graph): Opened {
    if (Object.keys(g.nodes).length === 0) return 'broken';
    this.editor.replace(withoutUnnamedIr(g), this.tried);
    this.tried = this.editor.graph;
    this.canvas.fit();
    if (Object.values(g.nodes).some((n) => isNam(n.type) && isMissing(this.cat, n))) {
      return 'no-model';
    }
    if (usesLostIr(g, this.hasIr)) return 'no-ir';
    return usesLostSample(g, this.hasSample) ? 'no-sample' : 'ok';
  }

  /** Puts what is selected on the clipboard, without the keyboard; whether there was something. */
  private copy(): boolean {
    const text = this.editor.copy();
    if (text === null) return false;
    const { clipboard } = navigator as { clipboard?: Clipboard };
    const done = clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));
    done.catch(() => {
      this.say('Copied for this rig only: Paste is at the top of the Add menu.');
    });
    return true;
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
      ...(plug ? [] : this.pasteEntry(spot)),
      ...this.nodeEntries(plug, spot),
      ...this.laneEntries(plug, spot),
      ...(plug ? [] : this.fileEntries()),
      ...this.modelEntries(plug, spot),
    ];
    const onCable = plug !== null || this.editor.selection.cable !== null;
    const none = onCable ? 'Nothing that fits the cable' : 'Nothing found';
    this.menu.open(entries, place, { none, opener });
  }

  /** What was copied here. Not into a cable: it may be more than one node. */
  private pasteEntry(spot: () => Point): MenuEntry[] {
    const { editor } = this;
    const { lastCopy, selection } = editor;
    if (lastCopy === null || selection.cable !== null) return [];
    const paste: MenuEntry = {
      category: 'Clipboard',
      icon: 'copy',
      name: 'Paste',
      about: 'Puts in what you copied last in this rig.',
      run: () => {
        editor.paste(lastCopy, spot());
      },
    };
    return [paste];
  }

  /** The built-in nodes. */
  private nodeEntries(plug: End | null, spot: () => Point): MenuEntry[] {
    return CATEGORIES.flatMap((category) =>
      this.cat
        .inCategory(category)
        .filter((d) => !isNam(d.key) && this.editor.fitsNode(d.key, plug))
        .map((d) => ({
          category: CATEGORY_NAMES[category],
          icon: category,
          name: d.label,
          about: NODE_ABOUT[d.key] ?? '',
          run: () => {
            this.editor.addNode(d.key, spot(), plug);
          },
        })),
    );
  }

  /** An empty lane, the ones that come with Klirr, and the ones saved by now. */
  private laneEntries(plug: End | null, spot: () => Point): MenuEntry[] {
    const { editor, library } = this;
    const entries: MenuEntry[] = [];
    if (editor.fitsLane(plug)) {
      entries.push({
        category: 'Lane',
        icon: 'lane',
        name: 'New lane',
        about: 'An empty lane, to keep nodes together that belong together: one name, one switch.',
        run: () => {
          editor.addLane(spot(), plug);
        },
      });
    }
    const add = (name: string, lane: object) => () => {
      if (!editor.addStoredLane(lane, spot(), plug)) {
        this.say(`Could not add ${name}: there is no usable lane in it.`, true);
      }
    };
    for (const { name, about, lane } of this.builtIn.lanes) {
      if (!editor.fitsLane(plug, lane)) continue;
      entries.push({ category: 'Lane', icon: 'lane', name, about, run: add(name, lane) });
    }
    for (const { name, lane } of library.list()) {
      if (!editor.fitsLane(plug, lane)) continue;
      entries.push({
        category: 'Lane',
        icon: 'lane',
        name,
        about: 'One of the lanes you saved.',
        run: add(name, lane),
        forget: {
          what: `saved lane ${name}`,
          run: () => {
            void this.remove({ kind: 'lane', id: name, name });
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
          icon: 'nam',
          name: m.name,
          title: m.name,
          about: describe(m),
          run: () => {
            editor.addNode(NAM_PREFIX + m.id, spot(), plug);
          },
          ...(this.modelLibrary.remove && {
            forget: {
              what: `NAM model ${m.name}`,
              run: () => void this.remove(modelAsset(m)),
            },
          }),
        })),
    );
  }

  /** What brings NAM models into the library. */
  private fileEntries(): MenuEntry[] {
    const category = 'NAM';
    const load: MenuEntry = {
      category,
      icon: 'add',
      name: 'Load a file…',
      about: 'Adds a .nam file: the sound of a real amp or pedal, captured by someone who owns it.',
      run: () => {
        this.modelPicker.click();
      },
    };
    const { folder } = this.modelLibrary;
    // With a cable selected, the model goes into it; the folder is for another time.
    if (!folder || this.editor.selection.cable !== null) return [load];
    const open: MenuEntry = {
      category,
      icon: 'folder',
      name: 'Open the folder',
      about: folder.path(),
      run: () => {
        this.openFolder();
      },
    };
    const choose: MenuEntry = {
      category,
      icon: 'folder',
      name: 'Choose another folder…',
      about: 'The folder your library is in, with your NAM models, cabinets and samples.',
      run: () => void this.chooseFolder(),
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

/** What a preset is, by its id in the library and the gallery. */
const kindOf = (id: string): StoredPreset['kind'] => (id.startsWith('rig:') ? 'rig' : 'amp');
const nameOf = (id: string) => id.slice(id.indexOf(':') + 1);

/** The nodes in a stored rig, unchecked: with hundreds of them, reading each in full takes long. */
function nodesOf(rig: object): readonly unknown[] {
  const { nodes } = rig as { nodes?: unknown };
  return Array.isArray(nodes) ? (nodes as unknown[]) : [];
}

function typeOf(node: unknown): string {
  const { type } = (node ?? {}) as { type?: unknown };
  return typeof type === 'string' ? type : '';
}

/** The names of the nodes that make the sound of a rig, for want of a better description. */
function contents(types: readonly string[], cat: Catalogue): string {
  const names = types.flatMap((type) => {
    const def = cat.get(type);
    return def && ['pedal', 'amp', 'cab'].includes(def.category) ? [def.label] : [];
  });
  return [...new Set(names)].join(', ');
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
