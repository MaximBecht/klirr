import '@fontsource/bebas-neue';
import '@fontsource/share-tech-mono';
import '@fontsource/barlow/300.css';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/600.css';
import './style.css';

import { guessKind, type SoundStore } from './assets/sounds';
import type { AudioEngine } from './audio/engine';
import type { BufferChoice, HostInfo, NativeEngine } from './audio/native';
import type {
  AmpEngine,
  DeviceInfo,
  EngineState,
  LatencyEstimate,
  Measurement,
  StartOptions,
} from './audio/types';
import { readConfig, recallBuffer, recallHost, writeConfig, type DesktopConfig } from './config';
import { downloadText, openInBrowser, setupHelp } from './help';
import type { ModelLibrary } from './models/types';
import { CABINET_CUSTOM, CABINET_NAMES, CHANNEL_NAMES, P, PARAMS, spec } from './params';
import {
  changePreset,
  cleanName,
  deletePreset,
  favouritesFromRaw,
  findPreset,
  lanesFromRaw,
  loadFavourites,
  loadLanes,
  loadPresets,
  loadRigPresets,
  presetsFromRaw,
  presetsToRaw,
  rigPresetsFromRaw,
  saveLane,
  savePreset,
  saveRigPreset,
  storeFavourites,
  storeLanes,
  storePresets,
  storeRigPresets,
  type Preset,
  type PresetChange,
  type PresetNotes,
  type RigPreset,
  type SavedLane,
} from './presets';
import { RecentMessages } from './report';
import type { Opened, Rig } from './rig';
import { rigEnabled } from './rig/flag';
import { SOUND_FILES, Samples } from './samples/library';
import { loadSettings, saveSettings } from './settings';
import * as fmt from './ui/format';
import { drawIcons, setLabel } from './ui/icons';
import { Knob, el, type KnobOptions } from './ui/knob';
import { Meter } from './ui/meter';
import { PagedWindow } from './ui/paged-window';
import type { Trouble } from './ui/audio-player';
import { SampleStrip } from './ui/sample-strip';
import { Segmented } from './ui/segmented';
import { loadShortcuts, Shortcuts, SHORTCUTS_KEY, storeShortcuts } from './ui/shortcuts';
import { ShortcutsPage } from './ui/shortcuts-page';
import { Metronome } from './ui/metronome-panel';
import { Tuner } from './ui/tuner-panel';

/**
 * The desktop app's UI (`vite --mode desktop`), whose audio runs on the native host, or the
 * web app. A build-time constant: each build drops the other's engine. It has to be decided
 * in this module; Rollup does not follow a constant imported from another one.
 */
const DESKTOP = import.meta.env.MODE === 'desktop';

// ── Elements ───────────────────────────────────────────────
function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e;
}
const app = $('app');
const tube = document.getElementById('tube') as SVGElement | null;
const power = $('power');
const statusText = $('status-text');
const hostSelect = $('host') as HTMLSelectElement;
const inputSelect = $('input-device') as HTMLSelectElement;
const channelSelect = $('input-channel') as HTMLSelectElement;
const outputSelect = $('output-device') as HTMLSelectElement;
const startBtn = $('start') as HTMLButtonElement;
const stopBtn = $('stop') as HTMLButtonElement;
const bypassBtn = $('bypass') as HTMLButtonElement;
const deviceNotice = $('device-notice');
const driverLine = $('driver-line');
const statusCluster = $('status');
const audioError = $('audio-error');
const footerStatus = $('footer-status');
const latencyOff = $('latency-off');
const latencyEngage = $('latency-engage') as HTMLButtonElement;
const latencyOn = $('latency-on');
const latencyDropouts = $('latency-dropouts');
const latParts = $('lat-parts');
const latTotal = $('lat-total');
const latDropouts = $('lat-dropouts');
const latDropoutsDetail = $('lat-dropouts-detail');
const latMeasured = $('lat-measured');
const latMeasuredDetail = $('lat-measured-detail');
const latMeasureBtn = $('lat-measure') as HTMLButtonElement;
const irButton = $('load-ir') as HTMLButtonElement;
const irFile = $('ir-file') as HTMLInputElement;
const irName = $('ir-name');
const dropOverlay = $('drop-overlay');
const bufferSelect = $('buffer') as HTMLSelectElement;
const bufferDetail = $('buffer-detail');
const rateSelect = $('sample-rate') as HTMLSelectElement;
const rateDetail = $('sample-rate-detail');
const setupButton = $('hardware-setup') as HTMLButtonElement;
const setupDetail = $('hardware-setup-detail');
const toneButton = $('test-tone') as HTMLButtonElement;
const presetsPanel = $('presets-panel');
const presetForm = $('preset-form') as HTMLFormElement;
const presetName = $('preset-name') as HTMLInputElement;
const presetSave = $('preset-save') as HTMLButtonElement;
const presetSelect = $('preset-select') as HTMLSelectElement;
const presetDelete = $('preset-delete') as HTMLButtonElement;

// ── Platform ───────────────────────────────────────────────
// Texts and controls for one platform only: `data-web` (the browser) or `data-desktop`
// (the desktop app, hidden until shown here). The stylesheet frames the amp per platform.
document.documentElement.dataset.platform = DESKTOP ? 'desktop' : 'web';
for (const e of document.querySelectorAll(DESKTOP ? '[data-web]' : '[data-desktop]')) e.remove();
for (const e of document.querySelectorAll<HTMLElement>('[data-desktop]')) e.hidden = false;

drawIcons(document);

// ── Panels ─────────────────────────────────────────────────
// What opens a panel (a menu item, the status cluster) looks pressed while it is open.
for (const panel of document.querySelectorAll<HTMLElement>('.panel[popover], .window[popover]')) {
  const openers = document.querySelectorAll(
    `[popovertarget="${panel.id}"]:not([popovertargetaction="hide"])`,
  );
  panel.addEventListener('toggle', (e) => {
    const open = e.newState === 'open';
    for (const o of openers) o.classList.toggle('is-open', open);
  });
}

// The other platform's engine is not in the build at all.
let engine: AmpEngine;
/** The desktop app's engine, for its extras (audio hosts); null in the browser. */
let native: NativeEngine | null = null;
/** The desktop engine's class, for its static calls; null in the browser. */
let Native: typeof NativeEngine | null = null;
/** The browser's engine, for its extras (NAM models); null in the desktop app. */
let browser: AudioEngine | null = null;
let hostList: Promise<HostInfo[]> = Promise.resolve([]);
if (DESKTOP) {
  const { NativeEngine } = await import('./audio/native');
  Native = NativeEngine;
  native = new NativeEngine();
  engine = native;
  hostList = NativeEngine.hosts();
} else {
  const { AudioEngine } = await import('./audio/engine');
  browser = new AudioEngine();
  engine = browser;
}

// ── State ──────────────────────────────────────────────────
const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
})();
let settings = loadSettings(storage);
/** Where the desktop app keeps the folder of NAM models if it has no settings file. */
const MODEL_FOLDER_KEY = 'klirr.model-folder';

/** The rig canvas, loaded only if it is switched on (see `rigEnabled`). */
const rigModule = rigEnabled(window.location.search, storage) ? await import('./rig') : null;
// Settings that only the rig has.
if (!rigModule) for (const e of document.querySelectorAll('[data-rig]')) e.remove();
/** The app's settings: a page for the devices, one for the latency, and so on. */
const settingsWindow = new PagedWindow($('settings-window'));
const helpWindow = new PagedWindow($('help-window'));
/** What is in front of the status line, when it is open. */
const windows: Pick<PagedWindow, 'tell'>[] = [settingsWindow, helpWindow];
/** Where the settings file is; the browser has none. */
const configPath = document.getElementById('config-path');

/** The rig, in place of the amp's knobs; null for the amp. */
let rig: Rig | null = null;

/**
 * The desktop app's settings file, once read: the desktop app keeps its settings there, not
 * in localStorage. Null in the browser, or if the file could not be read (then the desktop
 * app falls back to localStorage).
 */
let config: DesktopConfig | null = null;
/** Id of the platform's default audio host, which the settings file keys its entry by. */
let defaultHost = '';
/** Shown once the status line exists. */
let startupMessage: { text: string; isError: boolean } | null = null;
if (Native) {
  defaultHost = (await hostList.catch(() => [])).find((h) => h.isDefault)?.id ?? '';
  try {
    const loaded = await Native.loadConfig();
    if (configPath) configPath.textContent = loaded.path;
    if (loaded.status === 'new') {
      // First run: take over what the webview remembered, if anything.
      config = {
        ...writeConfig(loaded.config, settings, defaultHost),
        presets: presetsToRaw(loadPresets(storage)),
        rigPresets: loadRigPresets(storage),
        favouritePresets: loadFavourites(storage),
        rigLanes: loadLanes(storage),
      };
      void Native.saveConfig(config).catch(() => undefined);
    } else {
      config = loaded.config;
      settings = readConfig(config, defaultHost);
    }
    if (loaded.status === 'broken') {
      startupMessage = {
        text: `The settings file could not be read, so Klirr starts with its defaults. The old file is kept as ${loaded.brokenPath ?? 'a copy'}.`,
        isError: true,
      };
    } else if (loaded.status === 'newer') {
      startupMessage = {
        text: 'These settings come from a newer Klirr. Klirr keeps a copy of them before it saves its own.',
        isError: false,
      };
    }
  } catch (err) {
    if (configPath) configPath.textContent = 'not available';
    startupMessage = {
      text: `Could not read the settings file (${err instanceof Error ? err.message : String(err)}). Settings are kept in the window's storage instead.`,
      isError: true,
    };
  }
}

/** Saved presets, sorted by name. */
let presets: Preset[] = config ? presetsFromRaw(config.presets) : loadPresets(storage);
/** Saved rigs, likewise; used only on the rig canvas. */
let rigPresets: RigPreset[] = config
  ? rigPresetsFromRaw(config.rigPresets)
  : loadRigPresets(storage);
/** The favourites among the rigs that come with Klirr. */
let favourites = config ? favouritesFromRaw(config.favouritePresets) : loadFavourites(storage);

// The custom IR itself is not stored, so a stored "custom" cabinet cannot be restored.
if (settings.params[P.Cabinet] === CABINET_CUSTOM)
  settings.params[P.Cabinet] = spec(P.Cabinet).default;

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveFailed = false;
/** Writes the current settings into the settings file's copy (desktop). */
function updateConfig(): void {
  if (config) config = writeConfig(config, settings, defaultHost);
}
/** Saves the settings, once no more of them have changed for `delay` ms. */
function persist(delay = 300): void {
  updateConfig();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!config || !Native) {
      saveSettings(storage, settings);
      return;
    }
    Native.saveConfig(config).then(
      () => {
        saveFailed = false;
      },
      (err: unknown) => {
        // Once, not on every knob turn.
        if (!saveFailed) say(err instanceof Error ? err.message : String(err), true);
        saveFailed = true;
      },
    );
  }, delay);
}

function setParam(index: P, value: number): void {
  settings.params[index] = value;
  engine.setParam(index, value);
  persist();
}

/** What the status line showed, for bug reports (and the desktop app's log). */
const messages = new RecentMessages();
function remember(message: string, isError: boolean): void {
  messages.push(message, isError);
  Native?.log(isError ? `ERROR ${message}` : message);
}
// Script errors never reach the status line, but belong in a bug report.
window.addEventListener('error', (e) => {
  remember(`Script error: ${e.message} (${e.filename}:${String(e.lineno)})`, true);
});
window.addEventListener('unhandledrejection', (e) => {
  const reason: unknown = e.reason;
  remember(`Unhandled: ${reason instanceof Error ? reason.message : String(reason)}`, true);
});

let statusTimer: ReturnType<typeof setTimeout> | undefined;
function say(message: string, isError = false): void {
  remember(message, isError);
  footerStatus.textContent = message;
  footerStatus.classList.toggle('is-error', isError);
  for (const w of windows) w.tell(message, isError);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(
    () => {
      footerStatus.textContent = '';
      for (const w of windows) w.tell('', false);
    },
    isError ? 10000 : 4000,
  );
}
if (startupMessage) say(startupMessage.text, startupMessage.isError);

// ── Shortcuts ──────────────────────────────────────────────
/** The keys for everything here and on the rig canvas; the settings have a page for them. */
const shortcuts = new Shortcuts({
  stored: config?.shortcuts ?? loadShortcuts(storage),
  keep: (stored) => {
    if (config) {
      config = { ...config, shortcuts: stored };
      persist();
    } else if (!storeShortcuts(storage, stored)) {
      say('Could not keep the shortcuts: storage is full or turned off.', true);
    }
  },
});
shortcuts.listenTo(window);
if (!config) {
  // Another tab may change them too.
  window.addEventListener('storage', (e) => {
    if (e.key === SHORTCUTS_KEY || e.key === null) shortcuts.load(loadShortcuts(storage));
  });
}

// ── Meters ─────────────────────────────────────────────────
const inMeter = new Meter('IN', 'Input clipping: turn the trim or your interface gain down');
const outMeter = new Meter('OUT', 'Output at full scale');
const gateLed = el('span', 'led led--green');
gateLed.title = 'Noise gate open';
const limitLed = el('span', 'led led--amber');
limitLed.title = 'Safety limiter working: turn the master down';
outMeter.element.append(limitLed);
$('meters').append(inMeter.element, outMeter.element);

// The tuner: over the amp, or in a panel beside the rig, which then puts it there.
const unmuteBtn = $('unmute');
const tunerEngage = $('tuner-engage') as HTMLButtonElement;
const tuner = new Tuner({
  storage,
  apply: (on, mute) => {
    engine.setTuner(on, mute);
  },
  isRunning: () => engine.running,
  onMute: (isMuted) => {
    // Over the amp, the tuner covers the header, and has the same button.
    unmuteBtn.hidden = !isMuted || !rigModule;
  },
});
unmuteBtn.addEventListener('click', () => {
  tuner.unmute();
  say('The amp can be heard again. The tuner goes on.');
});
tunerEngage.addEventListener('click', () => {
  startBtn.click();
});

// The metronome, which is only beside the rig.
const metronome = rigModule
  ? new Metronome({
      storage,
      apply: (on, rhythm) => {
        engine.setMetronome(on, rhythm);
      },
      start: async () => {
        // It needs no guitar, so nobody has to let the browser have the microphone.
        if (!engine.running) await engage(false, 'The metronome runs.');
        return engine.running;
      },
    })
  : null;

let limitUntil = 0;
engine.onMeters = (m) => {
  const now = performance.now();
  inMeter.push(m.inputPeak, now);
  outMeter.push(m.outputPeak, now);
  gateLed.classList.toggle('is-on', m.gateOpen);
  if (m.limiterDb > 0.5) limitUntil = now + 500;
  tuner.hear(m.pitchHz);
  metronome?.hear(m.beat);
};
function frame(now: number): void {
  inMeter.draw(now);
  outMeter.draw(now);
  limitLed.classList.toggle('is-on', now < limitUntil);
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// ── Channel and cabinet ────────────────────────────────────
const channelButtons = new Segmented('Amp channel', CHANNEL_NAMES, (i) => {
  setParam(P.Channel, i);
  say(`Channel: ${CHANNEL_NAMES[i] ?? ''}`);
});
channelButtons.select(settings.params[P.Channel] ?? 0);
$('channel').append(channelButtons.element);

const cabinetButtons = new Segmented('Cabinet', CABINET_NAMES, (i) => {
  setParam(P.Cabinet, i);
});
cabinetButtons.select(settings.params[P.Cabinet] ?? 1);
cabinetButtons.setEnabled(CABINET_CUSTOM, false, 'Load an impulse response first (Cabinet menu)');
$('cabinet').append(cabinetButtons.element);

// ── Knobs ──────────────────────────────────────────────────
type KnobDef = Omit<KnobOptions, 'spec' | 'onInput'> & { param: P };
interface BlockDef {
  label: string;
  knobs: KnobDef[];
  extra?: HTMLElement;
}

const blocks: BlockDef[] = [
  {
    label: 'Input',
    extra: gateLed,
    knobs: [
      { param: P.InputGainDb, label: 'Trim', format: fmt.db, bipolar: true },
      { param: P.GateThresholdDb, label: 'Gate', format: fmt.gate, color: 'red' },
    ],
  },
  {
    label: 'Amp',
    knobs: [
      { param: P.Gain, label: 'Gain', format: (v) => fmt.dial(v) },
      { param: P.MasterDb, label: 'Master', format: fmt.level },
    ],
  },
  {
    label: 'Tone',
    knobs: [
      { param: P.BassDb, label: 'Bass', format: fmt.db, bipolar: true },
      { param: P.MidDb, label: 'Mid', format: fmt.db, bipolar: true },
      { param: P.TrebleDb, label: 'Treble', format: fmt.db, bipolar: true },
    ],
  },
  {
    label: 'Delay',
    knobs: [
      { param: P.DelayTimeMs, label: 'Time', format: fmt.time, color: 'blue', taper: 'log' },
      { param: P.DelayFeedback, label: 'Feedback', format: (v) => fmt.dial(v), color: 'blue' },
      { param: P.DelayMix, label: 'Mix', format: (v) => fmt.dial(v), color: 'blue' },
    ],
  },
  {
    label: 'Reverb',
    knobs: [
      { param: P.ReverbSize, label: 'Size', format: (v) => fmt.dial(v), color: 'green' },
      { param: P.ReverbDamping, label: 'Damp', format: (v) => fmt.dial(v), color: 'green' },
      { param: P.ReverbMix, label: 'Mix', format: (v) => fmt.dial(v), color: 'green' },
    ],
  },
];

const knobs = new Map<P, Knob>();
const knobPanel = $('knobs');
for (const block of blocks) {
  const section = el('div', 'knob-block');
  const label = el('div', 'block-label');
  label.textContent = block.label;
  if (block.extra) label.append(block.extra);
  const row = el('div', 'knobs-row');
  for (const { param, ...def } of block.knobs) {
    const knob = new Knob({
      ...def,
      spec: spec(param),
      onInput: (v) => {
        setParam(param, v);
      },
    });
    knob.setValue(settings.params[param] ?? spec(param).default);
    knobs.set(param, knob);
    row.append(knob.element);
  }
  section.append(label, row);
  knobPanel.append(section);
}

// ── Bypass ─────────────────────────────────────────────────
function renderBypass(): void {
  const on = settings.params[P.Bypass] === 1;
  bypassBtn.classList.toggle('active', on);
  bypassBtn.setAttribute('aria-pressed', String(on));
  app.classList.toggle('is-bypassed', on);
}
bypassBtn.addEventListener('click', () => {
  const on = settings.params[P.Bypass] !== 1;
  setParam(P.Bypass, on ? 1 : 0);
  renderBypass();
  say(on ? 'Bypass on: dry signal' : 'Bypass off');
});
renderBypass();

// ── Samples ────────────────────────────────────────────────
/** Riffs and sound files, for the sample player of the amp or those of the rig. */
const samples = new Samples({
  engine,
  start: async () => {
    // Just to listen, nobody has to let the browser have the microphone.
    await engage(false);
    return engine.running;
  },
});
/** The amp's own sample player. The rig canvas has it in the rig, the desktop app has none. */
let sampleStrip: SampleStrip | null = null;
if (!DESKTOP && !rigModule) {
  const strip = new SampleStrip(
    {
      play: $('sample-play') as HTMLButtonElement,
      menu: $('sample-select') as HTMLSelectElement,
      bar: $('sample-bar'),
      time: $('sample-time'),
    },
    samples,
    say,
  );
  sampleStrip = strip;
  engine.onTaps = (taps) => {
    strip.hear(taps);
  };
  const file = $('sample-file') as HTMLInputElement;
  file.accept = SOUND_FILES;
  $('sample-load').addEventListener('click', () => {
    file.click();
  });
  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (chosen) void loadSample(chosen);
  });
} else {
  document.getElementById('sample-section')?.remove();
}

/** Loads a sound file for the amp's sample player, which plays it if audio runs. */
async function loadSample(file: File): Promise<void> {
  try {
    sampleStrip?.choose(await samples.addFile(file), engine.running);
  } catch (err) {
    say(`Could not load ${file.name}: ${err instanceof Error ? err.message : String(err)}`, true);
    return;
  }
  say(`Sample loaded: ${file.name}`);
}

// ── Rig ────────────────────────────────────────────────────
/** The NAM models: the browser's, or the folder of the desktop app. */
async function openModels(): Promise<ModelLibrary> {
  if (!DESKTOP) {
    const { BrowserModels } = await import('./models/browser');
    return new BrowserModels({
      addModel: (id, prepared) => {
        browser?.addModel(id, prepared);
      },
    });
  }
  const { NativeModels } = await import('./models/native');
  const chosen = config ? config.modelFolder : storage?.getItem(MODEL_FOLDER_KEY);
  let folder = typeof chosen === 'string' && chosen !== '' ? chosen : null;
  return new NativeModels(
    () => folder,
    (next) => {
      folder = next;
      if (config) {
        config = { ...config, modelFolder: next };
        persist();
      } else {
        storage?.setItem(MODEL_FOLDER_KEY, next);
      }
    },
  );
}

/** The user's impulse responses and samples, likewise; and what shows a file in the folder. */
async function openSounds(): Promise<{
  sounds: SoundStore;
  reveal?: typeof import('./assets/native').revealFile;
}> {
  if (!DESKTOP) {
    const { BrowserSounds } = await import('./assets/browser');
    return { sounds: new BrowserSounds() };
  }
  const { NativeSounds, revealFile } = await import('./assets/native');
  return { sounds: new NativeSounds(), reveal: revealFile };
}

/**
 * What may keep the library's player silent in the desktop app: the webview plays it, on the
 * system's default output, and the engine may have that to itself. The webview does not notice: it
 * goes on as if it were heard.
 */
function previewTrouble(): Trouble | null {
  if (!native?.running) return null;
  const host = settings.host.toLowerCase();
  if (host === 'wasapi-exclusive' && settings.outputDeviceId === '') {
    return {
      text: 'Klirr has the sound device to itself (WASAPI exclusive). Stop the sound to listen here.',
      isCertain: true,
    };
  }
  if (host !== 'wasapi-exclusive' && host !== 'asio') return null;
  return {
    text: 'Plays on the system’s default output. If you hear nothing, stop Klirr’s sound first.',
    isCertain: false,
  };
}

/** The settings that only the rig has: the interface's level, the workspace, the library. */
function setupRigSettings(rig: Rig): void {
  const level = $('interface-level') as HTMLInputElement;
  const showLevel = () => {
    const dbu = rig.interfaceDbu;
    level.value = dbu === null ? '' : String(Math.round(dbu * 100) / 100);
  };
  level.addEventListener('change', () => {
    const dbu = level.valueAsNumber;
    rig.setInterfaceDbu(Number.isFinite(dbu) ? dbu : null);
    showLevel();
  });
  showLevel();

  const hints = $('hints');
  const showHints = () => {
    hints.textContent = rig.hints ? 'ON' : 'OFF';
    hints.setAttribute('aria-pressed', String(rig.hints));
  };
  hints.addEventListener('click', () => {
    rig.showHints(!rig.hints);
    showHints();
  });
  showHints();
  $('reset-layout').addEventListener('click', () => {
    rig.resetLayout();
    say('The panels are back in their places.');
  });

  // Only where the library is a folder: the page is not there otherwise.
  if (!DESKTOP) return;
  const path = $('library-folder');
  const showPath = () => {
    path.textContent = rig.libraryFolder ?? '—';
  };
  $('settings-window').addEventListener('toggle', showPath);
  $('library-folder-open').addEventListener('click', () => {
    rig.openFolder();
  });
  $('library-folder-choose').addEventListener('click', () => {
    void rig.chooseFolder().then(showPath);
  });
}

if (rigModule && metronome) {
  /** Saved lanes, sorted by name; kept where the presets are. */
  let lanes = config ? lanesFromRaw(config.rigLanes) : loadLanes(storage);
  // Another tab may save lanes too.
  if (!config) {
    window.addEventListener('storage', () => {
      lanes = loadLanes(storage);
      rig?.showLibrary();
    });
  }
  const keepLanes = (next: SavedLane[], done: string) => {
    lanes = next;
    let kept = true;
    if (config) {
      config = { ...config, rigLanes: lanes };
      persist();
    } else {
      kept = storeLanes(storage, lanes);
    }
    if (kept) say(done);
    else say('Could not keep the lane: storage is full or turned off.', true);
    rig?.showLibrary();
  };
  const inStorage = rigModule.storageRigStore(storage);
  rig = new rigModule.Rig({
    engine,
    models: await openModels(),
    ...(await openSounds()),
    samples,
    preview: {
      // The desktop app's devices are not the webview's: that plays on the system's default.
      device: () => (DESKTOP ? '' : settings.outputDeviceId),
      trouble: previewTrouble,
    },
    presets: {
      list: () => [
        ...rigPresets.map((p) => ({ kind: 'rig' as const, ...p })),
        ...presets.map((p) => ({ kind: 'amp' as const, ...p })),
      ],
      open: choosePreset,
      remove: removePreset,
      change: editPreset,
      favourites: () => favourites,
      setFavourite,
      leave: () => {
        currentPreset = null;
        presetName.value = '';
        rig?.gallery.forgetTags();
        renderPresets();
      },
      showGallery: (visible) => {
        presetsPanel.togglePopover(visible);
      },
    },
    store: config
      ? rigModule.configRigStore(
          () => config ?? {},
          (field, value) => {
            if (!config) return;
            config = { ...config, [field]: value };
            // The rig has waited already, until it was left alone.
            persist(0);
          },
          inStorage,
        )
      : inStorage,
    params: () => settings.params,
    say,
    shortcuts,
    tuner,
    metronome,
    askInterfaceDbu: () => {
      // It may be asked for in the window of a panel.
      window.focus();
      settingsWindow.open('device', $('interface-level'));
    },
    lanes: {
      list: () => lanes,
      has: (name) => findPreset(lanes, name) !== undefined,
      save: (name, lane) => {
        const known = findPreset(lanes, name) !== undefined;
        keepLanes(saveLane(lanes, name, lane), `${known ? 'Lane updated' : 'Lane saved'}: ${name}`);
      },
      remove: (name) => {
        keepLanes(deletePreset(lanes, name), `Saved lane deleted: ${name}`);
      },
    },
  });
  app.classList.add('has-rig');
  knobPanel.after(rig.element);
  $('drop-what').textContent = 'DROP NAM MODEL (.NAM), IMPULSE RESPONSE (.WAV) OR SOUND FILE';
  // The line under the canvas says what can be done there: that is all there is below it.
  const footer = footerStatus.parentElement;
  rig.holdStatus(footerStatus);
  footer?.remove();
  setLabel(bypassBtn, 'bypass', 'BYPASS ALL');
  // Two low rows in place of three, as the canvas needs the room: one with everything about the
  // app, and the toolbar, which is about playing.
  const header = document.querySelector('.amp-header');
  const menuBar = document.querySelector('.menu-bar');
  const transport = document.querySelector('.transport');
  if (menuBar) {
    document.querySelector('.brand')?.after(menuBar);
    menuBar.prepend(...rig.menus.buttons);
  }
  header?.insertBefore(unmuteBtn, statusCluster);
  if (transport) rig.holdTransport(transport);
  setupRigSettings(rig);
  const describeGestures = () => {
    rigModule.describeGestures($('guide-list'), shortcuts);
  };
  describeGestures();
  shortcuts.onChange(describeGestures);
  $('guide-tour').addEventListener('click', () => {
    helpWindow.close();
    rig?.startTour();
  });
  // The amp has one cabinet. Here each is a node with a menu of its own, which loads files too.
  $('menu-cabinet').remove();
  $('menu-presets').remove();
  $('cabinet-panel').remove();
  $('menu-tuner').remove();
  $('tuner-panel').remove();
  $('preset-info').textContent = 'A preset holds the whole rig. Opening one can be undone.';
}

if (!rig) {
  const panel = $('tuner-panel');
  panel.addEventListener('toggle', () => {
    const isOpen = panel.matches(':popover-open');
    tuner.setView(isOpen ? window : null);
    if (isOpen) tuner.opened();
  });
}

// ── Devices ────────────────────────────────────────────────
/** The devices of the current host, as last listed. */
let inputs: DeviceInfo[] = [];

function fillSelect(
  select: HTMLSelectElement,
  devices: DeviceInfo[],
  selected: string,
  fallback: string,
): void {
  select.replaceChildren(new Option(fallback, ''));
  for (const d of devices) select.append(new Option(d.label, d.id));
  select.value = selected;
  if (select.value !== selected) select.value = '';
}

/** Offers the channels the selected input has (two where that is unknown). */
function fillChannels(): void {
  const id = inputSelect.value;
  const device = inputs.find((d) => (id ? d.id === id : d.isDefault));
  const count = Math.max(1, device?.channels ?? 2);
  const label = (i: number) =>
    count === 2 ? (i === 0 ? 'Input 1 (left)' : 'Input 2 (right)') : `Input ${String(i + 1)}`;
  channelSelect.replaceChildren(
    ...Array.from({ length: count }, (_, i) => new Option(label(i), String(i))),
  );
  channelSelect.value = String(settings.inputChannel);
  if (channelSelect.value !== String(settings.inputChannel)) channelSelect.value = '0';
}

async function refreshDevices(): Promise<void> {
  try {
    const devices = await engine.listDevices(hostSelect.value);
    inputs = devices.inputs;
    fillSelect(inputSelect, devices.inputs, settings.inputDeviceId, 'System default input');
    if (engine.canChooseOutput) {
      fillSelect(outputSelect, devices.outputs, settings.outputDeviceId, 'System default output');
    }
  } catch (err) {
    inputs = [];
    say(`Could not list audio devices: ${engine.describeError(err)}`, true);
  }
  fillChannels();
  updateNotice();
  void refreshBuffers();
}

/** Whether the chosen input channel is one the running input does not deliver. */
let channelSilent = false;

function updateNotice(): void {
  const notes: string[] = [];
  if (!engine.canChooseOutput) {
    notes.push(
      'This browser always plays on the system default output. To choose the output device, use Chrome or Edge.',
    );
  }
  const channels = engine.inputChannelCount();
  channelSilent = engine.running && settings.inputChannel >= channels;
  if (channelSilent) {
    notes.push(
      `This input delivers ${channels === 1 ? 'one channel' : `${String(channels)} channels`} only, so input ${String(settings.inputChannel + 1)} is silent. Choose input 1.`,
    );
  }
  if (engine.labelsNeedPermission && !engine.hasInput && inputSelect.options.length <= 1) {
    notes.push('Device names appear once you engage and allow audio input.');
  }
  if (!engine.labelsNeedPermission && inputSelect.options.length <= 1) {
    notes.push(
      'This driver lists no input devices. Connect your interface or choose another driver.',
    );
  }
  deviceNotice.textContent = notes.join(' ');
  deviceNotice.hidden = notes.length === 0;
  updateDriverLine();
  if (!native) describeWebRate();
}

/** Shows why audio could not start, where the devices are chosen, and opens that. */
function showAudioError(message: string): void {
  audioError.textContent = message;
  audioError.hidden = false;
  settingsWindow.open('device');
}
function clearAudioError(): void {
  audioError.hidden = true;
}

/**
 * What to start with. The desktop app opens what the menus show: a remembered device or
 * driver that is not there now would only fail to open. The browser opens the remembered
 * device, since it lists names only once audio input was allowed.
 */
function startOptions(input = true): StartOptions {
  const options = { ...settings, input, params: [...settings.params] };
  options.inputChannel = Number(channelSelect.value);
  if (DESKTOP) {
    options.host = hostSelect.value;
    options.inputDeviceId = inputSelect.value;
    options.outputDeviceId = outputSelect.value;
  }
  options.rate = requestedRate();
  return options;
}

/**
 * The sample rate to ask for: the chosen one, where the driver lets Klirr choose it (asking
 * an ASIO driver would change the interface's rate for every program).
 */
function requestedRate(): number | null {
  if (!native || settings.rate === null) return null;
  return bufferChoice && bufferChoice.rates.length === 0 ? null : settings.rate;
}

if (!engine.canChooseOutput) {
  outputSelect.replaceChildren(new Option('System default output', ''));
  outputSelect.disabled = true;
}
fillChannels();

for (const select of [hostSelect, inputSelect, channelSelect, outputSelect]) {
  select.addEventListener('change', clearAudioError);
}
inputSelect.addEventListener('change', () => {
  settings.inputDeviceId = inputSelect.value;
  fillChannels();
  settings.inputChannel = Number(channelSelect.value);
  persist();
  forgetMeasurement();
  engine
    .setInputDevice(inputSelect.value, settings.inputChannel)
    .then(() => {
      renderInput();
      updateNotice();
    })
    .catch((err: unknown) => {
      say(engine.describeError(err), true);
    });
});
channelSelect.addEventListener('change', () => {
  settings.inputChannel = Number(channelSelect.value);
  persist();
  forgetMeasurement();
  engine
    .setInputChannel(settings.inputChannel)
    .then(updateNotice)
    .catch((err: unknown) => {
      say(engine.describeError(err), true);
    });
  updateNotice();
});
outputSelect.addEventListener('change', () => {
  settings.outputDeviceId = outputSelect.value;
  // The buffer belongs to the output: bring back the one chosen for it.
  if (config) recallBuffer(config, settings, defaultHost);
  persist();
  forgetMeasurement();
  void refreshBuffers();
  const switched = native
    ? native.reconfigure({
        outputDeviceId: outputSelect.value,
        buffer: settings.buffer,
        rate: settings.rate,
      })
    : engine.setOutputDevice(outputSelect.value);
  switched.then(reportBuffer).catch((err: unknown) => {
    say(`Could not switch output: ${engine.describeError(err)}`, true);
  });
});
engine.watchDevices(() => {
  void refreshDevices();
});

// The audio host (driver API): desktop only.
/** The hosts as listed, for what their Hardware Setup opens. */
let hosts: HostInfo[] = [];
async function fillHosts(): Promise<void> {
  try {
    hosts = await hostList;
    hostSelect.replaceChildren(...hosts.map((h) => new Option(h.name, h.isDefault ? '' : h.id)));
  } catch (err) {
    say(`Could not list audio drivers: ${engine.describeError(err)}`, true);
  }
  hostSelect.value = settings.host;
  if (hostSelect.value !== settings.host) {
    // The remembered driver is not there (another build or machine): use the default, with
    // what was chosen on it.
    hostSelect.value = '';
    settings.host = '';
    if (config) recallHost(config, settings, defaultHost);
  }
  describeSetup();
}
hostSelect.addEventListener('change', () => {
  // Each driver keeps its own devices and buffer: the old one's are in the file already.
  updateConfig();
  settings.host = hostSelect.value;
  if (config) recallHost(config, settings, defaultHost);
  persist();
  forgetMeasurement();
  describeSetup();
  void refreshDevices().then(() => {
    if (!native) return;
    const { host, inputDeviceId, outputDeviceId, inputChannel, buffer, rate } = startOptions();
    native
      .reconfigure({ host, inputDeviceId, outputDeviceId, inputChannel, buffer, rate })
      .then(() => {
        updateNotice();
        reportBuffer();
      })
      .catch((err: unknown) => {
        say(engine.describeError(err), true);
      });
  });
});

// ── Hardware setup (desktop only) ──────────────────────────
// Opens where the settings for every program live (the ASIO driver's control panel, the
// system's sound settings). Klirr itself only asks for what applies to it while it runs.
function setupTarget(): string | null {
  const host = hosts.find((h) => (hostSelect.value ? h.id === hostSelect.value : h.isDefault));
  return host?.hardwareSetup ?? null;
}

function describeSetup(): void {
  const target = setupTarget();
  setupButton.disabled = target === null;
  setupDetail.textContent = target
    ? `Opens ${target}, where the settings for every program live: Klirr leaves them as they are.`
    : 'This driver has no settings window to open.';
}

setupButton.addEventListener('click', () => {
  if (!Native) return;
  setupButton.disabled = true;
  Native.hardwareSetup(hostSelect.value, outputSelect.value)
    .then(() => refreshBuffers())
    .catch((err: unknown) => {
      say(engine.describeError(err), true);
    })
    .finally(() => {
      setupButton.disabled = setupTarget() === null;
    });
});

// ── Sample rate and buffer (desktop only) ──────────────────
/** What the current driver and devices allow, as last asked; null if unknown. */
let bufferChoice: BufferChoice | null = null;
/** Counts the questions, so only the latest answer shows. */
let bufferQuery = 0;

const frameMs = (frames: number, rate: number) => `${((frames / rate) * 1000).toFixed(1)} ms`;
const framesText = (frames: number, rate: number) =>
  `${String(frames)} frames · ${frameMs(frames, rate)}`;

/** Asks the driver what it allows on the devices the menus show, and fills the menu. */
async function refreshBuffers(): Promise<void> {
  if (!Native) return;
  const query = ++bufferQuery;
  let choice: BufferChoice | null;
  let error = '';
  try {
    choice = await Native.bufferChoice(
      hostSelect.value,
      inputSelect.value,
      outputSelect.value,
      settings.rate,
    );
  } catch (err) {
    choice = null;
    error = engine.describeError(err);
  }
  if (query !== bufferQuery) return;
  bufferChoice = choice;
  fillRates();
  fillBuffers(error);
}

const kHz = (rate: number) => `${String(rate / 1000)} kHz`;

/** The sample rate menu: choosable where the rate is Klirr's alone (WASAPI exclusive). */
function fillRates(): void {
  const c = bufferChoice;
  const running = native?.runningBuffer() ?? null;
  if (!c || c.rates.length === 0) {
    const rate = running?.sampleRate ?? c?.sampleRate;
    rateSelect.replaceChildren(new Option(rate ? kHz(rate) : 'Not available', ''));
    rateSelect.disabled = true;
    const who = c?.setBy === 'the Windows audio engine' ? 'Windows' : 'the driver';
    rateDetail.textContent = c
      ? `Set by ${who} for every program${setupTarget() ? ', in Hardware setup' : ''}. Klirr runs at whatever it is set to.`
      : '';
    return;
  }
  const chosen = settings.rate !== null && c.rates.includes(settings.rate) ? settings.rate : null;
  rateSelect.replaceChildren(
    new Option('Device default', ''),
    ...c.rates.map((r) => new Option(kHz(r), String(r))),
  );
  rateSelect.disabled = false;
  rateSelect.value = chosen === null ? '' : String(chosen);
  const now = running ? `Running at ${kHz(running.sampleRate)}. ` : '';
  rateDetail.textContent = `${now}The device runs at this rate while Klirr holds it, and goes back to its own when Klirr lets go.`;
}

rateSelect.addEventListener('change', () => {
  settings.rate = rateSelect.value === '' ? null : Number(rateSelect.value);
  persist();
  forgetMeasurement();
  // The buffer sizes are counted at the rate.
  void refreshBuffers();
  if (!native) return;
  native
    .reconfigure({ rate: settings.rate })
    .then(() => {
      reportBuffer();
      fillRates();
    })
    .catch((err: unknown) => {
      say(engine.describeError(err), true);
    });
});

/** The browser's rate: the system's, shown only. */
function describeWebRate(): void {
  const rate = engine.sampleRate();
  rateSelect.replaceChildren(new Option(rate ? kHz(rate) : 'Set by the system', ''));
  rateDetail.textContent = rate
    ? 'The browser runs at the rate the system sets for the output device.'
    : 'Engage to see the rate the system runs the output at.';
}

function fillBuffers(error = ''): void {
  const c = bufferChoice;
  if (!c) {
    bufferSelect.replaceChildren(new Option('Not available', ''));
    bufferSelect.disabled = true;
    describeBuffer(error ? `The driver did not say which sizes it allows: ${error}` : '');
    return;
  }
  if (c.sizes.length === 0) {
    const running = native?.runningBuffer()?.frames ?? null;
    const frames = running ?? c.default;
    const label =
      frames === null ? `Set by ${c.setBy ?? 'the driver'}` : framesText(frames, c.sampleRate);
    bufferSelect.replaceChildren(new Option(label, ''));
    bufferSelect.disabled = true;
    describeBuffer();
    return;
  }
  // The default is the first entry already (and a stored size equal to it shows as it).
  const sizes = c.sizes.filter((n) => n !== c.default);
  const chosen = settings.buffer === c.default ? null : settings.buffer;
  // A size chosen before (on another rate, or a driver update since) stays selectable.
  if (chosen !== null && !sizes.includes(chosen)) {
    sizes.push(chosen);
    sizes.sort((a, b) => a - b);
  }
  const auto =
    c.default === null
      ? 'Driver default (its own setting)'
      : `Default · ${framesText(c.default, c.sampleRate)}`;
  bufferSelect.replaceChildren(
    new Option(auto, ''),
    ...sizes.map((n) => new Option(framesText(n, c.sampleRate), String(n))),
  );
  bufferSelect.disabled = false;
  bufferSelect.value = chosen === null ? '' : String(chosen);
  describeBuffer();
}

/** The line under the menu: who sets the size, and what runs. */
function describeBuffer(extra = ''): void {
  const lines: string[] = [];
  const c = bufferChoice;
  if (c && c.sizes.length === 0) {
    const where = setupTarget() ? ' Change it in Hardware setup, on the Device page.' : '';
    lines.push(
      `On this driver ${c.setBy ?? 'the driver'} sets the buffer, for every program, so Klirr leaves it alone.${where}`,
    );
  } else if (c) {
    // ASIO drivers run one size for everyone; some keep the last size a program asked for.
    const asio = hostSelect.value.toLowerCase() === 'asio';
    lines.push(
      asio
        ? 'Klirr asks the driver for this size when it opens it. Most drivers go back to their own size when Klirr closes; some keep the last size a program asked for. If you hear dropouts, go one size up.'
        : 'Klirr asks for this size when it opens the devices; it applies to Klirr only. If you hear dropouts, go one size up.',
    );
  }

  const running = native?.runningBuffer() ?? null;
  if (running?.frames != null) {
    const now = `Running at ${framesText(running.frames, running.sampleRate)}.`;
    if (running.refused !== null && (running.requested !== null || running.requestedRate !== null))
      lines.push(
        `${now} The driver would not run as asked, so Klirr opened it with its own setup.`,
      );
    else if (running.requested !== null && running.requested !== running.frames)
      lines.push(`${now} The driver rounded the ${String(running.requested)} frames asked for.`);
    else lines.push(now);
  } else if (!engine.running) {
    lines.push('Takes effect when you engage.');
  }
  if (extra) lines.push(extra);
  bufferDetail.textContent = lines.join(' ');
}

/** After a (re)start: says so if the driver refused the size asked for. */
function reportBuffer(): void {
  describeBuffer();
  const running = native?.runningBuffer();
  if (running?.refused) {
    say(`The driver would not run as asked, so Klirr uses its own setup. ${running.refused}`, true);
  }
}

bufferSelect.addEventListener('change', () => {
  settings.buffer = bufferSelect.value === '' ? null : Number(bufferSelect.value);
  persist();
  forgetMeasurement();
  describeBuffer();
  if (!native) return;
  const wasRunning = engine.running;
  native
    .reconfigure({ buffer: settings.buffer })
    .then(() => {
      reportBuffer();
      const running = runningSetup().join(', ');
      if (wasRunning && running) say(`Restarted at ${running}`);
    })
    .catch((err: unknown) => {
      say(engine.describeError(err), true);
    });
});
settingsWindow.onPage = (page) => {
  if (page !== 'device') setTestTone(false);
  if (native) {
    describeBuffer();
    fillRates();
  } else {
    describeWebRate();
  }
  updateLatency();
};

// ── Start / stop ───────────────────────────────────────────
let engineState: EngineState = 'stopped';
engine.onStateChange = (state) => {
  engineState = state;
  power.classList.toggle('is-online', state === 'running');
  power.classList.toggle('is-starting', state === 'starting');
  statusText.textContent =
    state === 'running' ? 'ACTIVE' : state === 'starting' ? 'WARMING UP' : 'OFFLINE';
  tube?.classList.toggle('is-on', state === 'running');
  stopBtn.disabled = state === 'stopped';
  if (state === 'stopped') {
    inMeter.reset();
    outMeter.reset();
    gateLed.classList.remove('is-on');
    metronome?.stop();
  }
  if (state !== 'running') measurement = null;
  dropouts = engine.dropouts();
  toneOn = false;
  renderTone();
  renderInput();
  sampleStrip?.setState(state);
  // The engine may want the device that the library plays on for itself (see `previewTrouble`).
  if (native) rig?.stopPreview();
  updateLatency();
  if (native) {
    describeBuffer();
    fillRates();
  } else {
    describeWebRate();
  }
};
if (native) {
  native.onRestarted = () => {
    measurement = null;
    reportBuffer();
    fillRates();
    void refreshBuffers();
    updateNotice();
    updateLatency();
    const running = runningSetup().join(', ');
    say(
      running
        ? `The driver asked for a restart: now running at ${running}.`
        : 'The driver asked for a restart.',
    );
  };
}
engine.onDeviceLost = (message) => {
  say(message, true);
};

/** Whether a guitar can be heard: audio may run without one, to play a sample. */
const guitarOn = () => engine.running && engine.hasInput;

/** For the buttons in the panels that do the same as the one in the header. */
function labelEngage(button: HTMLElement): void {
  if (engineState === 'starting') button.textContent = 'WARMING UP…';
  else setLabel(button, 'play', 'ENGAGE');
}

/** What waits for the guitar: the buttons that connect it, and what listens to it. */
function renderInput(): void {
  startBtn.disabled = engineState === 'starting' || guitarOn();
  latMeasureBtn.disabled = !guitarOn() || measuring;
  tunerEngage.disabled = engineState === 'starting';
  labelEngage(tunerEngage);
  const isRunning = engineState === 'running';
  tuner.setOff(guitarOn() ? null : isRunning ? 'No guitar is connected' : 'Audio is off');
}

/**
 * Starts the audio. Call it from a click: the browser only lets audio start in one (the
 * context is created before the first await). Resolves once audio runs, or once it failed
 * (the error is shown in the settings). Without `input`, only what Klirr plays by itself is heard
 * until the guitar is connected; `what` says what that is.
 */
function engage(input = true, what = 'Playing a sample.'): Promise<void> {
  say('Starting…');
  return engine
    .start(startOptions(input))
    .then(async () => {
      if (!engine.running) return;
      clearAudioError();
      say(engine.hasInput ? 'Ready. Play!' : `${what} ENGAGE connects your guitar.`);
      reportBuffer();
      await refreshDevices();
    })
    .catch((err: unknown) => {
      const message = engine.describeError(err);
      say(message, true);
      showAudioError(message);
    });
}
/** Opens the input while a sample plays on. */
async function connectGuitar(): Promise<void> {
  startBtn.disabled = true;
  say('Connecting your guitar…');
  try {
    await engine.setInputDevice(settings.inputDeviceId, Number(channelSelect.value));
    if (guitarOn()) {
      clearAudioError();
      say('Ready. Play!');
    }
  } catch (err) {
    const message = engine.describeError(err);
    say(message, true);
    showAudioError(message);
  }
  renderInput();
  await refreshDevices();
}
startBtn.title = 'Starts the sound and connects your guitar';
bypassBtn.title = 'Your guitar as it comes in, past everything here';
startBtn.addEventListener('click', () => {
  void (engine.running ? connectGuitar() : engage());
});
stopBtn.addEventListener('click', () => {
  void engine.stop().then(() => {
    say('Stopped');
    updateNotice();
  });
});

// ── Test tone ──────────────────────────────────────────────
let toneOn = false;
function renderTone(): void {
  const starting = engineState === 'starting';
  toneButton.disabled = starting;
  toneButton.textContent = starting ? '…' : toneOn ? 'ON' : 'OFF';
  toneButton.setAttribute('aria-pressed', String(toneOn));
  toneButton.title = engineState === 'stopped' ? 'Starts the audio, then the tone' : '';
}
function setTestTone(on: boolean): void {
  if (on === toneOn) return;
  toneOn = on && engine.running;
  engine.setTestTone(toneOn);
  renderTone();
}
toneButton.addEventListener('click', () => {
  if (engineState !== 'stopped') {
    setTestTone(!toneOn);
    return;
  }
  // Audio is off: start it, then the tone. Audio keeps running when the tone stops.
  void engage().then(() => {
    if (engine.running && settingsWindow.inView === 'device') setTestTone(true);
  });
});
renderTone();

// ── Latency ────────────────────────────────────────────────
/** The last loopback measurement; void once the devices change or audio stops. */
let measurement: (Measurement & { ok: true }) | null = null;
let measuring = false;
/** Dropouts since Engage, sampled once a second; null when unknown. */
let dropouts: { count: number; addedMs: number } | null = null;
/** The dropout count when the last measurement was taken. */
let dropoutsAtMeasurement = 0;
/** The estimate when the last measurement was taken, to tell what it misses. */
let estimateAtMeasurement: LatencyEstimate | null = null;

const ms = (v: number) => `${v.toFixed(1)} ms`;

/** What the estimate is made of. */
function describeEstimate(e: LatencyEstimate): string {
  const input = e.inputMs === null ? 'Input not reported' : `Input ${ms(e.inputMs)}`;
  return `${input} + output ${ms(e.outputMs)} + engine ${ms(e.engineMs)}, as ${engine.estimateSource} reports it.`;
}
// The same as the Engage button in the header.
latencyEngage.addEventListener('click', () => {
  startBtn.click();
});

/**
 * What the estimate missed, by the measurement: the part of the latency the driver does not
 * report (converters, its own safety buffers). Empty when it cannot tell.
 */
function describeUnreported(): string {
  const e = estimateAtMeasurement;
  if (!measurement || !e || e.inputMs === null) return '';
  const missing = measurement.totalMs - e.totalMs;
  if (missing < 0.5)
    return ` ${sentenceCase(engine.estimateSource)} reports all of it (within 0.5 ms).`;
  return ` ${sentenceCase(engine.estimateSource)} reports ${ms(e.totalMs)} of it; ${ms(missing)} is not reported (converters and buffers it does not count).`;
}
const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

function describeDropouts(): string {
  if (!engine.running) return 'Dropouts are counted while audio runs.';
  if (!dropouts || dropouts.count === 0) return 'No dropouts since Engage.';
  return `${plural(dropouts.count, 'dropout')} since Engage, adding about ${ms(dropouts.addedMs)} of latency.`;
}

function updateLatency(): void {
  updateDriverLine();
  // The figures only matter while they are in view.
  if (settingsWindow.inView !== 'latency') return;
  // While audio is off, the reason that there are none comes with the way to get them.
  latencyOff.hidden = engineState === 'running';
  latencyOn.hidden = latencyDropouts.hidden = engineState !== 'running';
  latencyEngage.disabled = engineState !== 'stopped';
  labelEngage(latencyEngage);
  const e = engine.latencyEstimate();
  latTotal.textContent = e ? `≈ ${ms(e.totalMs)}` : '—';
  latParts.textContent = e ? describeEstimate(e) : '';
  latDropouts.textContent = dropouts ? String(dropouts.count) : '—';
  latDropoutsDetail.textContent = describeDropouts();
  if (measurement) {
    latMeasured.textContent = ms(measurement.totalMs);
    latMeasuredDetail.textContent = `Round trip ${ms(measurement.roundTripMs)} + engine, ${String(measurement.hits)} clicks agreed, ${plural(dropoutsAtMeasurement, 'dropout')} before it.${describeUnreported()}`;
  } else if (!measuring) {
    latMeasured.textContent = '—';
    if (!guitarOn()) latMeasuredDetail.textContent = 'Engage, then measure.';
  }
}

// ── Driver line ────────────────────────────────────────────
// Under the power state and the meters: what audio runs on, at what sample rate and buffer
// size; while stopped, what Engage will open. Latency figures are in the settings only.
function driverName(): string {
  if (!DESKTOP) return 'Browser audio';
  return hostSelect.selectedOptions[0]?.text ?? 'Default driver';
}

/** Sample rate and buffer size while running, e.g. ["48 kHz", "256 samples"]. */
function runningSetup(): string[] {
  const parts: string[] = [];
  const rate = engine.sampleRate();
  if (rate) parts.push(`${String(rate / 1000)} kHz`);
  const b = engine.bufferFrames();
  const input = b?.input ?? b?.output;
  const output = b?.output ?? b?.input;
  if (input != null && output != null) {
    parts.push(
      input === output
        ? `${String(input)} samples`
        : `${String(input)}/${String(output)} samples in/out`,
    );
  }
  return parts;
}

function updateDriverLine(): void {
  const parts = [driverName()];
  /** What the user should do something about; shown also where there is no room for the rest. */
  const alerts: string[] = [];
  if (engine.running) {
    parts.push(...runningSetup());
    const count = dropouts?.count ?? 0;
    if (!engine.hasInput) parts.push('no input');
    if (count > 0) alerts.push(plural(count, 'dropout'));
    if (channelSilent) alerts.push(`input ${String(settings.inputChannel + 1)} silent`);
  } else if (engineState === 'starting') {
    parts.push('opening…');
  } else {
    const input = inputSelect.selectedOptions[0]?.text;
    if (input) parts.push(input);
  }
  const warning = alerts.length > 0;
  const setup = el('span', 'driver-setup');
  setup.textContent = parts.join(' · ') + (warning ? ' · ' : '');
  driverLine.replaceChildren(setup, alerts.join(' · '));
  statusCluster.title = `Audio settings: ${[...parts, ...alerts].join(' · ')}`;
  driverLine.classList.toggle('is-idle', engineState === 'stopped');
  driverLine.classList.toggle('is-warning', warning);
  // A click leads to what it says.
  statusCluster.dataset.opensPage =
    engine.running && (dropouts?.count ?? 0) > 0 ? 'latency' : 'device';
}

// Polling reads a few properties once a second: no cost to the audio.
setInterval(() => {
  if (!engine.running) return;
  dropouts = engine.dropouts();
  updateLatency();
}, 1000);
$('latency-help').addEventListener('click', () => {
  helpWindow.open('latency');
});
$('help-latency-settings').addEventListener('click', () => {
  settingsWindow.open('latency');
});

/** Invalidates the measurement when the path it measured changes. */
function forgetMeasurement(): void {
  if (!measurement) return;
  measurement = null;
  latMeasuredDetail.textContent = 'The devices changed: measure again.';
  updateLatency();
}

const MEASURE_ERRORS: Record<Exclude<Measurement, { ok: true }>['reason'], string> = {
  'no-signal':
    'No click came back. Is the cable going from the output to the selected input, and is the interface gain up?',
  noisy: 'The input is not quiet. Mute your strings and turn noisy pedals off, then try again.',
  inconsistent:
    'The clicks came back at different times. Something else may be playing into the input: try again.',
  stopped: 'Audio stopped during the measurement.',
};

latMeasureBtn.addEventListener('click', () => {
  // The clicks replace the amp; the tone would cover them.
  setTestTone(false);
  estimateAtMeasurement = engine.latencyEstimate();
  measuring = true;
  latMeasureBtn.disabled = true;
  latMeasured.textContent = '…';
  latMeasuredDetail.textContent = 'Measuring: you will hear a few clicks.';
  engine
    .measureLatency()
    .then((m) => {
      measurement = m.ok ? m : null;
      dropoutsAtMeasurement = dropouts?.count ?? 0;
      if (!m.ok) {
        latMeasured.textContent = '—';
        latMeasuredDetail.textContent = MEASURE_ERRORS[m.reason];
      }
    })
    .catch((err: unknown) => {
      latMeasuredDetail.textContent = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      measuring = false;
      latMeasureBtn.disabled = !guitarOn();
      updateLatency();
    });
});

// ── Impulse responses ──────────────────────────────────────
/** Whether an impulse response is loaded, so the custom cabinet can be chosen. */
let irLoaded = false;
async function loadIr(file: File): Promise<void> {
  try {
    // Without a name, as the amp has but one.
    await engine.loadIr('', await file.arrayBuffer());
  } catch (err) {
    say(`Could not load ${file.name}: ${err instanceof Error ? err.message : String(err)}`, true);
    return;
  }
  irName.textContent = file.name;
  irName.title = file.name;
  irName.classList.add('is-loaded');
  irLoaded = true;
  cabinetButtons.setEnabled(CABINET_CUSTOM, true, file.name);
  cabinetButtons.select(CABINET_CUSTOM);
  setParam(P.Cabinet, CABINET_CUSTOM);
  say(`Cabinet IR loaded: ${file.name}`);
}

irButton.addEventListener('click', () => {
  irFile.click();
});
irFile.addEventListener('change', () => {
  const file = irFile.files?.[0];
  irFile.value = '';
  if (file) void loadIr(file);
});

async function openDropped(file: File): Promise<void> {
  if (!sampleStrip) return loadIr(file);
  const isIr = guessKind(file.name, await file.arrayBuffer()) === 'ir';
  return isIr ? loadIr(file) : loadSample(file);
}

let dragDepth = 0;
const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  dropOverlay.hidden = false;
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.hidden = true;
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const files = [...(e.dataTransfer?.files ?? [])];
  if (rig) rig.dropFiles(files, e);
  else if (files[0]) void openDropped(files[0]);
});

// ── Presets ────────────────────────────────────────────────
/** An amp preset, or (on the rig canvas, which opens both) a rig. */
type PresetKind = 'amp' | 'rig';
/** What is saved here: rigs on the canvas. */
const ownKind: PresetKind = rig ? 'rig' : 'amp';
const presetsOf = (kind: PresetKind): readonly (PresetNotes & { name: string })[] =>
  kind === 'rig' ? rigPresets : presets;

/** The preset last loaded or saved, shown in the menu. */
let currentPreset: { kind: PresetKind; name: string } | null = null;
/** A preset's value in the menu: an amp preset and a rig may share a name. */
const presetValue = (kind: PresetKind, name: string) => `${kind}:${name}`;
/** Whether the delete button waits for a second click. */
let deleteArmed = false;
let armTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Writes the presets of one kind where the settings go (the settings file, or localStorage),
 * then says `done`, or that storage refused them.
 */
function keepPresets(kind: PresetKind, done: string): void {
  let kept = true;
  if (config) {
    config =
      kind === 'rig' ? { ...config, rigPresets } : { ...config, presets: presetsToRaw(presets) };
    persist();
  } else {
    kept = kind === 'rig' ? storeRigPresets(storage, rigPresets) : storePresets(storage, presets);
  }
  sayKept(kept, done);
}

function sayKept(kept: boolean, done: string): void {
  if (kept) say(done);
  else say('Could not keep the presets: storage is full or turned off.', true);
}

/** Sets every parameter but bypass to the preset's. */
function applyPreset(preset: Preset): Opened {
  for (const sp of PARAMS) {
    if (sp.index === P.Bypass) continue;
    let v = preset.params[sp.index] ?? sp.default;
    // The impulse response itself is not part of the preset.
    if (sp.index === P.Cabinet && v === CABINET_CUSTOM && !irLoaded) v = sp.default;
    settings.params[sp.index] = v;
    engine.setParam(sp.index, v);
    knobs.get(sp.index)?.setValue(v);
  }
  channelButtons.select(settings.params[P.Channel] ?? 0);
  cabinetButtons.select(settings.params[P.Cabinet] ?? spec(P.Cabinet).default);
  persist();
  return preset.params[P.Cabinet] === CABINET_CUSTOM && !irLoaded ? 'no-ir' : 'ok';
}

/** Opens a preset of either kind; null if there is none of that name. */
function openPreset(kind: PresetKind, name: string): Opened | null {
  if (kind === 'rig') {
    const preset = findPreset(rigPresets, name);
    return preset && rig ? rig.openRig(preset.rig) : null;
  }
  const preset = findPreset(presets, name);
  if (!preset) return null;
  return rig ? rig.openAmp(preset.params) : applyPreset(preset);
}

function renderSaveButton(): void {
  const name = cleanName(presetName.value);
  const known = findPreset(presetsOf(ownKind), name);
  presetSave.disabled = !name;
  presetSave.textContent = known ? 'UPDATE' : 'SAVE';
  rig?.gallery.offerTags(known?.tags ?? []);
}

function setDeleteArmed(armed: boolean): void {
  clearTimeout(armTimer);
  deleteArmed = armed;
  presetDelete.classList.toggle('is-armed', armed);
  presetDelete.textContent = armed ? 'SURE?' : 'DELETE';
  presetDelete.title = armed ? 'Click again to delete this preset' : 'Delete this preset';
  if (armed) {
    armTimer = setTimeout(() => {
      setDeleteArmed(false);
    }, 3000);
  }
}

/** Fills the preset menu; it shows the current preset, if there is one. */
function renderPresets(): void {
  setDeleteArmed(false);
  const optionsOf = (kind: PresetKind) =>
    presetsOf(kind).map((p) => new Option(p.name, presetValue(kind, p.name)));
  const options: HTMLElement[] = [];
  if (rig) {
    for (const [kind, label] of [
      ['rig', 'Rigs'],
      ['amp', 'Amp presets'],
    ] as const) {
      const group = document.createElement('optgroup');
      group.label = label;
      group.append(...optionsOf(kind));
      if (group.childElementCount > 0) options.push(group);
    }
  } else {
    options.push(...optionsOf('amp'));
  }
  const none = options.length === 0;
  if (none) {
    options.unshift(new Option('No presets yet', '', true, true));
  } else if (currentPreset === null) {
    const prompt = new Option('Choose a preset…', '', true, true);
    prompt.disabled = true;
    options.unshift(prompt);
  }
  presetSelect.replaceChildren(...options);
  if (currentPreset !== null) {
    presetSelect.value = presetValue(currentPreset.kind, currentPreset.name);
  }
  presetSelect.disabled = none;
  presetDelete.disabled = currentPreset === null;
  renderSaveButton();
  rig?.showLibrary();
  if (presetsPanel.matches(':popover-open')) rig?.showPresets();
}

/** Opens a preset, and says so. Returns whether it is open. */
function choosePreset(kind: PresetKind, name: string): boolean {
  const opened = openPreset(kind, name);
  if (opened === null) return false;
  if (opened === 'broken') {
    renderPresets(); // back to the preset from before
    say(`Could not load ${name}: there is no usable rig in it.`, true);
    return false;
  }
  currentPreset = { kind, name };
  presetName.value = name;
  rig?.gallery.forgetTags();
  renderPresets();
  const lacks = {
    ok: '',
    'no-model': '. It uses a NAM model that is not here: add its file to the library.',
    'no-ir': rig
      ? '. It uses a cabinet IR that is not here: add its file, or choose another in the cabinet.'
      : '. It uses a custom IR: load one in the Cabinet menu.',
    'no-sample': '. It plays a sound file that is not here: add it to the library.',
  }[opened];
  say(`Preset loaded: ${name}${lacks}`);
  return true;
}

presetSelect.addEventListener('change', () => {
  const { value } = presetSelect;
  const kind: PresetKind = value.startsWith('rig:') ? 'rig' : 'amp';
  choosePreset(kind, value.slice(presetValue(kind, '').length));
});

function removePreset(kind: PresetKind, name: string): void {
  if (kind === 'rig') rigPresets = deletePreset(rigPresets, name);
  else presets = deletePreset(presets, name);
  if (currentPreset?.kind === kind && currentPreset.name === name) currentPreset = null;
  keepPresets(kind, `Preset deleted: ${name}`);
  renderPresets();
}

/** Changes the name, the tags or the star of a preset. Returns what is wrong with that, or null. */
function editPreset(kind: PresetKind, name: string, change: PresetChange): string | null {
  const next = change.name === undefined ? name : cleanName(change.name);
  if (!next) return 'It needs a name.';
  const changed =
    kind === 'rig' ? changePreset(rigPresets, name, change) : changePreset(presets, name, change);
  if (!changed) return `There is another preset with the name ${next}.`;
  if (kind === 'rig') rigPresets = changed as RigPreset[];
  else presets = changed as Preset[];
  if (currentPreset?.kind === kind && currentPreset.name === name) {
    // The form is about it, unless another name was typed into it.
    if (presetName.value === name) presetName.value = next;
    currentPreset = { kind, name: next };
  }
  rig?.renamePreset(presetValue(kind, name), presetValue(kind, next));
  keepPresets(kind, change.favourite === undefined ? `Preset changed: ${next}` : starred(change));
  renderPresets();
  return null;
}

const starred = ({ favourite }: Pick<PresetChange, 'favourite'>) =>
  favourite ? 'Added to the favourites' : 'Taken out of the favourites';

/** Stars a rig that comes with Klirr: there is no preset to keep that with. */
function setFavourite(id: string, favourite: boolean): void {
  favourites = favourites.filter((f) => f !== id);
  if (favourite) favourites.push(id);
  let kept = true;
  if (config) {
    config = { ...config, favouritePresets: favourites };
    persist();
  } else {
    kept = storeFavourites(storage, favourites);
  }
  sayKept(kept, starred({ favourite }));
  renderPresets();
}

presetDelete.addEventListener('click', () => {
  if (currentPreset === null) return;
  if (!deleteArmed) {
    setDeleteArmed(true);
    return;
  }
  removePreset(currentPreset.kind, currentPreset.name);
  presetSelect.focus();
});

presetName.addEventListener('input', renderSaveButton);
presetForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = cleanName(presetName.value);
  if (!name) return;
  const existed = findPreset(presetsOf(ownKind), name) !== undefined;
  const notes = { tags: rig?.gallery.tagField.value, saved: Date.now() };
  if (rig) {
    const content = rig.toPreset();
    if (!content) {
      say('The rig is empty: there is nothing to save.', true);
      return;
    }
    rigPresets = saveRigPreset(rigPresets, name, content, notes);
  } else {
    presets = savePreset(presets, name, settings.params, notes);
  }
  currentPreset = { kind: ownKind, name };
  presetName.value = name;
  rig?.gallery.forgetTags();
  rig?.setPreset(presetValue(ownKind, name));
  keepPresets(ownKind, `${existed ? 'Preset updated' : 'Preset saved'}: ${name}`);
  renderPresets();
  rig?.gallery.reveal(presetValue(ownKind, name));
});
renderPresets();
if (rig) {
  const shown = rig;
  const info = $('preset-info').parentElement ?? $('preset-info');
  shown.gallery.mount({ panel: presetsPanel, form: presetForm, name: presetName, info });
  windows.push(shown.gallery);
  presetsPanel.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') shown.showPresets();
  });
  presetsPanel.addEventListener('toggle', (e) => {
    if (e.newState === 'closed') shown.keepTried();
  });
}

// ── Settings ───────────────────────────────────────────────
{
  /** Opens and closes something over the app. It may be asked for in the window of a panel. */
  const toggles = (id: string) => ({
    opens: id,
    run: () => {
      window.focus();
      $(id).togglePopover();
    },
  });
  shortcuts.provide({
    engage: () => {
      if (guitarOn()) stopBtn.click();
      else startBtn.click();
    },
    bypass: {
      name: rig ? 'Bypass all' : 'Bypass',
      run: () => {
        bypassBtn.click();
      },
    },
    presets: toggles('presets-panel'),
    settings: {
      always: true,
      run: () => {
        window.focus();
        settingsWindow.open();
      },
    },
    help: {
      ...toggles('help-window'),
      run: () => {
        window.focus();
        if ($('help-window').matches(':popover-open')) helpWindow.close();
        else helpWindow.open();
      },
    },
    ...(!rig && { cabinet: toggles('cabinet-panel'), tuner: toggles('tuner-panel') }),
  });
  shortcuts.mark(startBtn, 'engage');
  shortcuts.mark(stopBtn, 'engage', 'Stops the sound');
  shortcuts.mark(bypassBtn, 'bypass');
  shortcuts.mark($('menu-settings'), 'settings', 'Settings');
  shortcuts.mark($('menu-help'), 'help', 'Help');
  if (!rig) {
    shortcuts.mark($('menu-presets'), 'presets', 'Presets');
    shortcuts.mark($('menu-cabinet'), 'cabinet', 'Cabinet');
    shortcuts.mark($('menu-tuner'), 'tuner', 'Tuner');
  }

  const page = new ShortcutsPage($('shortcut-list'), shortcuts, {
    say,
    inBrowser: !DESKTOP,
    hasRig: rig !== null,
  });
  $('shortcuts-hint').textContent = page.hint();
  const resetAll = $('reset-shortcuts') as HTMLButtonElement;
  let armed: ReturnType<typeof setTimeout> | undefined;
  const showReset = () => {
    clearTimeout(armed);
    armed = undefined;
    resetAll.disabled = !shortcuts.isChanged();
    resetAll.textContent = 'RESET ALL';
    resetAll.title = '';
  };
  resetAll.addEventListener('click', () => {
    if (armed === undefined) {
      resetAll.textContent = 'SURE?';
      resetAll.title = 'Click again to reset all shortcuts';
      armed = setTimeout(showReset, 3000);
      return;
    }
    shortcuts.resetAll();
    // The button is off now, and the keyboard goes on from here.
    $('settings-window-shortcuts').focus({ preventScroll: true });
    say('All shortcuts are as they were at first.');
  });
  shortcuts.onChange(showReset);
  showReset();
}

// ── Help ───────────────────────────────────────────────────
/** The audio setup for a bug report: what runs, or what Engage would open. */
function audioReport(): [string, string][] {
  const text = (select: HTMLSelectElement) => select.selectedOptions[0]?.text ?? '—';
  const lines: [string, string][] = [
    ['State', engineState],
    ['Driver', driverName()],
    ['Input', `${text(inputSelect)} · ${text(channelSelect)}`],
    ['Output', engine.canChooseOutput ? text(outputSelect) : 'system default (browser)'],
  ];
  if (engine.running) {
    lines.push(['Running', runningSetup().join(', ') || 'not reported']);
    if (!engine.hasInput) lines.push(['Input open', 'no, only samples play']);
    lines.push(['Input channels', String(engine.inputChannelCount())]);
  }
  const running = native?.runningBuffer();
  if (native) {
    lines.push([
      'Buffer asked',
      settings.buffer === null ? 'driver default' : String(settings.buffer),
    ]);
    lines.push(['Rate asked', settings.rate === null ? 'device default' : String(settings.rate)]);
    if (running?.refused) lines.push(['Refused', running.refused]);
  }
  const e = engine.latencyEstimate();
  if (e) {
    const input = e.inputMs === null ? 'not reported' : ms(e.inputMs);
    lines.push([
      'Latency estimate',
      `input ${input}, output ${ms(e.outputMs)}, engine ${ms(e.engineMs)}, total ${ms(e.totalMs)} (${engine.estimateSource})`,
    ]);
  }
  lines.push([
    'Measured',
    measurement
      ? `${ms(measurement.totalMs)} (round trip ${ms(measurement.roundTripMs)}, ${String(measurement.hits)} clicks)`
      : 'not measured',
  ]);
  lines.push(['Dropouts', describeDropouts()]);
  lines.push(['Custom IR', irName.classList.contains('is-loaded') ? 'loaded' : 'none']);
  return lines;
}

setupHelp({
  platform: DESKTOP ? 'desktop' : 'web',
  diagnostics: () => (Native ? Native.diagnostics() : Promise.resolve(null)),
  audio: audioReport,
  params: () => [...settings.params],
  messages: () => messages.all(),
  openLink: (url) => (Native ? Native.openLink(url) : openInBrowser(url)),
  saveReport: (name, text) => (Native ? Native.saveReport(name, text) : downloadText(name, text)),
  sayError: (message) => {
    say(message, true);
  },
});

if (DESKTOP) {
  // The amp or the rig is built: size the window and show it, before the drivers are listed
  // (which can take a moment with ASIO).
  const { fitWindow, openWindow, readWindowState } = await import('./window');
  const opened = rig
    ? openWindow(readWindowState(config?.window), (state) => {
        if (!config) return;
        config = { ...config, window: state };
        persist(0);
      })
    : fitWindow(app);
  opened.catch((err: unknown) => {
    say(`Could not size the window: ${err instanceof Error ? err.message : String(err)}`, true);
  });
  await fillHosts();
}
void refreshDevices();
rig?.welcome();
