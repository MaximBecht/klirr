// The inspector, a panel beside the canvas: what is selected, its model and settings, with exact
// values. What is done with nodes and lanes (copying, deleting...) is in their menu.

import './inspector.css';

import {
  activeParams,
  endInfo,
  hasFootswitch,
  MAX_JACK_LABEL,
  MAX_LANE_NAME,
  signalChannels,
  type Cable,
  type Dir,
  type End,
  type Graph,
  type GraphNode,
  spareJacks,
  type Lane,
  type NodeTypeDef,
  type ParamDef,
} from '../graph';
import { CABINET_CUSTOM, CABINET_NAMES } from '../params';
import { icon, kindIcon, setIcon, setLabel, type IconName } from '../ui/icons';
import { el } from '../ui/knob';
import { fromPosition, toPosition } from '../ui/taper';
import { describe, NAM_PREFIX, type ModelInfo } from '../models/types';
import type { SavedLane } from '../presets';
import {
  CAB,
  canBeStereo,
  canBypass,
  fileNameOf,
  lookOf,
  missingNote,
  MIX_INPUTS,
  nameOf,
  NODE_ABOUT,
  NODE_NOTES,
  STEREO,
} from './catalogue';
import type { RigEditor } from './editor';
import { bypassNote } from './face';

/** Node categories, in menu order. */
export const CATEGORY_NAMES = {
  pedal: 'Pedal',
  amp: 'Amp',
  cab: 'Cabinet',
  utility: 'Utility',
  analyzer: 'Analyzer',
  input: 'Input',
  output: 'Output',
} as const;

/** The lanes the user has saved, to add to any rig. */
export interface LaneLibrary {
  list: () => readonly SavedLane[];
  has: (name: string) => boolean;
  /** Keeps a lane under `name`, in place of one that has that name. */
  save: (name: string, lane: object) => void;
  remove: (name: string) => void;
}

/** What the inspector needs to know about NAM models. */
export interface ModelSettings {
  /** The model with this id, if it is in the library. */
  info: (id: string) => ModelInfo | undefined;
  /** The input level (dBu) the user's audio interface clips at; null if they have not said. */
  interfaceDbu: () => number | null;
  setInterfaceDbu: (dbu: number | null) => void;
}

/** Interface levels that make sense, in dBu. */
export const INTERFACE_DBU = { min: -20, max: 40 } as const;

export class Inspector {
  readonly element = el('div', 'rig-inspector');
  /** The node or lane it shows, if it is just one. */
  private subject = '';
  /** What it was built for; it is rebuilt when this changes. */
  private built = '';
  /** Brings the fields up to date with the node or lane. */
  private refresh: ((g: Graph) => void)[] = [];

  constructor(
    private readonly editor: RigEditor,
    private readonly library: LaneLibrary,
    private readonly models: ModelSettings,
    /** Whether a node has a loop recorded, which would be lost if it were built anew. */
    private readonly hasLoop: (node: string) => boolean,
  ) {
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Selection');
    this.render();
  }

  render(): void {
    const { graph: g, selection } = this.editor;
    const [id, ...more] = this.editor.selectedItems;
    const only = id !== undefined && more.length === 0 ? id : '';
    const node = g.nodes[only];
    const lane = g.lanes[only];
    const key = JSON.stringify(
      node
        ? [node.id, node.type, node.config]
        : lane
          ? [lane.id, lane.jacks.map((j) => j.id), lane.cutOff, this.canBypassLane(lane)]
          : [selection.nodes.size, selection.lanes.size, selection.cable],
    );
    if (key !== this.built) {
      this.built = key;
      this.refresh = [];
      this.element.replaceChildren(...this.build(g, node, lane));
      if (only !== this.subject) this.element.scrollTop = 0;
      this.subject = only;
    }
    for (const f of this.refresh) f(g);
  }

  /** Builds it anew: the node types changed. */
  rebuild(): void {
    this.built = '';
    this.render();
  }

  private build(g: Graph, node: GraphNode | undefined, lane: Lane | undefined): HTMLElement[] {
    const { nodes, lanes, cable } = this.editor.selection;
    if (node) return this.forNode(node);
    if (lane) return this.forLane(lane);
    if (cable !== null) return this.forCable(g, cable);
    const counts = [count(nodes.size, 'node'), count(lanes.size, 'lane')].filter((c) => c !== '');
    if (counts.length === 0) {
      return [hint('Select a node, a lane or a cable to see its settings.')];
    }
    const group = button('', () => {
      this.editor.group();
    });
    setLabel(group, 'group', 'GROUP INTO A LANE');
    group.title = 'Pack them into a new lane (Ctrl+G)';
    return [
      head(counts.join(', '), 'Selected'),
      section(
        '',
        hint('Drag one of them to move all. A right click on one has more to do with them.'),
        group,
      ),
    ];
  }

  private canBypassLane(lane: Lane): boolean {
    return hasFootswitch(this.editor.graph, this.editor.cat, lane);
  }

  private forLane(lane: Lane): HTMLElement[] {
    const { editor } = this;
    const { id } = lane;
    const canBypass = this.canBypassLane(lane);
    const top = head('', 'Lane', 'lane', canBypass ? this.power(id) : undefined);
    const name = this.textField(
      MAX_LANE_NAME,
      (g) => g.lanes[id]?.name,
      (text) => {
        editor.renameLane(id, text);
      },
    );
    const save = button('', () => {
      const lane = editor.graph.lanes[id];
      if (!lane) return;
      this.library.save(lane.name, editor.storedLane(id));
      this.render();
    });
    save.classList.add('inspector-main');
    save.title = 'Keep this lane in the library, to add it to any rig';
    this.refresh.push((g) => {
      const lane = g.lanes[id];
      if (!lane) return;
      const title = top.querySelector('.inspector-name');
      if (title) title.textContent = lane.name;
      setLabel(save, 'save', this.library.has(lane.name) ? 'UPDATE SAVED LANE' : 'SAVE LANE');
    });
    const out = [top, section('Lane', field('Name', name), save), this.jacksOf(lane)];
    if (canBypass) {
      const menu = select(
        [
          ['ring', 'Ring out'],
          ['cut', 'Cut off'],
        ],
        lane.cutOff ? 'cut' : 'ring',
        (v) => {
          editor.setCutOff(id, v === 'cut');
        },
      );
      const note =
        'What echoes in the lane do when it is bypassed. Cut off, it also takes no computing time.';
      out.push(section('Bypass', field('When bypassed', menu), hint(note)));
    }
    return out;
  }

  /** The jacks of a lane, to name, add and remove. */
  private jacksOf({ id, jacks }: Lane): HTMLElement {
    const { editor } = this;
    const rows = jacks.map(({ id: jack, dir }) => {
      const label = this.textField(
        MAX_JACK_LABEL,
        (g) => g.lanes[id]?.jacks.find((j) => j.id === jack)?.label,
        (text) => {
          editor.renameJack(id, jack, text);
        },
      );
      const remove = button('', () => {
        editor.removeJack(id, jack);
      });
      remove.append(icon('close'));
      remove.title = 'Remove this jack';
      remove.classList.add('inspector-remove');
      this.refresh.push((g) => {
        const now = g.lanes[id]?.jacks.find((j) => j.id === jack);
        remove.setAttribute('aria-label', `Remove jack ${now?.label ?? jack}`);
      });
      const pair = el('div', 'inspector-jack');
      pair.append(field(dir === 'in' ? 'Input' : 'Output', label), remove);
      return pair;
    });
    const add = (dir: Dir, what: string) => {
      const b = button('', () => {
        editor.addJack(id, dir);
      });
      setLabel(b, 'add', what);
      b.setAttribute('aria-label', `Add ${what.toLowerCase()}`);
      b.title = `Add an ${what.toLowerCase()} jack`;
      return b;
    };
    const spare = button('REMOVE UNUSED', () => {
      editor.removeSpareJacks(id);
    });
    spare.title = 'Remove the jacks that nothing is plugged into';
    this.refresh.push((g) => {
      spare.hidden = spareJacks(g, id).length === 0;
    });
    const buttons = el('div', 'inspector-buttons');
    buttons.append(add('in', 'INPUT'), add('out', 'OUTPUT'), spare);
    return section('Jacks', ...rows, buttons);
  }

  /** The switch of a node or a lane, with the red light that it has on the canvas. */
  private power(id: string, isAnalyzer = false): HTMLButtonElement {
    const [on, off] = isAnalyzer ? ['Live', 'Frozen'] : ['On', 'Bypassed'];
    const b = el('button', 'inspector-power');
    b.type = 'button';
    b.setAttribute('aria-label', isAnalyzer ? 'Live or frozen' : 'On or bypassed');
    b.addEventListener('click', () => {
      this.editor.toggleBypass(id);
    });
    const text = el('span');
    b.append(el('span', 'rig-led'), text);
    this.refresh.push((g) => {
      const bypass = (g.nodes[id] ?? g.lanes[id])?.bypass === true;
      b.setAttribute('aria-pressed', String(!bypass));
      b.title = isAnalyzer ? 'Freeze the picture. The sound goes on.' : bypassNote(bypass);
      text.textContent = bypass ? off : on;
    });
    return b;
  }

  /** A field for a name that must not be empty. */
  private textField(
    max: number,
    get: (g: Graph) => string | undefined,
    set: (text: string) => void,
  ): HTMLInputElement {
    const input = el('input', 'text-input inspector-text');
    input.type = 'text';
    input.maxLength = max;
    input.addEventListener('change', () => {
      set(input.value);
      input.value = get(this.editor.graph) ?? '';
    });
    this.refresh.push((g) => {
      if (!this.isFocused(input)) input.value = get(g) ?? '';
    });
    return input;
  }

  /** Whether the user is in a field, in whatever window the panel is. */
  private isFocused(field: HTMLElement): boolean {
    return field.ownerDocument.activeElement === field;
  }

  private forNode(n: GraphNode): HTMLElement[] {
    const { cat } = this.editor;
    const def = cat.get(n.type);
    if (!def) return [head(nameOf(cat, n), 'Not here'), section('', hint(missingNote(n.type)))];
    const nam = n.type.startsWith(NAM_PREFIX)
      ? this.models.info(n.type.slice(NAM_PREFIX.length))
      : undefined;
    const category = CATEGORY_NAMES[def.category];
    const out = [
      head(
        def.label,
        nam ? `${category} · ${describe(nam)}` : category,
        nam ? 'nam' : def.category,
        canBypass(def) ? this.power(n.id, def.category === 'analyzer') : undefined,
      ),
    ];
    const setup: HTMLElement[] = [];
    const models = cat.inCategory(def.category);
    if (models.length > 1) {
      const menu = select(
        models.map((m) => [m.key, m.label]),
        def.key,
        (type) => {
          this.editor.switchType(n.id, type);
        },
      );
      setup.push(field('Model', menu));
    }
    if ('inputs' in def.defaultConfig) {
      const counts = Array.from({ length: MIX_INPUTS.max - MIX_INPUTS.min + 1 }, (_, i) =>
        String(MIX_INPUTS.min + i),
      );
      const menu = select(
        counts.map((c) => [c, c]),
        String(n.config.inputs),
        (v) => {
          this.editor.setConfig(n.id, 'inputs', Number(v));
        },
      );
      setup.push(field('Inputs', menu));
    }
    if (canBeStereo(def)) {
      const menu = select(
        [
          ['mono', 'Mono'],
          ['stereo', 'Stereo'],
        ],
        n.config[STEREO] === true ? 'stereo' : 'mono',
        (v) => {
          if (this.hasLoop(n.id)) {
            this.editor.onMessage('Clear the loop first: it would be lost.', true);
            this.rebuild();
            return;
          }
          this.editor.setConfig(n.id, STEREO, v === 'stereo');
        },
      );
      setup.push(field('Channels', menu));
    }
    if (setup.length > 0) out.push(section('Setup', ...setup));
    const params =
      n.type === CAB
        ? [this.cabinetOf(n.id)]
        : activeParams(def, n.config).map((p) => this.param(n.id, def, p));
    if (this.editor.knobsOf(n.id).length > 0) params.unshift(this.resetButton(n.id));
    if (params.length > 0) out.push(section('Parameters', ...params));
    if (nam) out.push(...this.calibration(n.id, nam));
    const about = [NODE_ABOUT[n.type], NODE_NOTES[n.type]].filter((text) => text !== undefined);
    if (about.length > 0) out.push(section('About', ...about.map(hint)));
    return out;
  }

  /** Beside the heading of the parameters: puts the knobs back. */
  private resetButton(id: string): HTMLButtonElement {
    const b = button('', () => {
      this.editor.resetKnobs(id);
    });
    setIcon(b, 'reset', 'Reset knobs');
    b.title = 'Turn all knobs back to where they are in a new one';
    b.classList.add('btn--icon', 'inspector-reset');
    this.refresh.push(() => {
      b.disabled = !this.editor.canResetKnobs(id);
    });
    return b;
  }

  /** What a cabinet plays. It is chosen on the node, among all that are in the library. */
  private cabinetOf(id: string): HTMLElement {
    const name = el('span', 'inspector-value');
    name.title = 'Choose another in the menu on the node, or in the library';
    this.refresh.push((g) => {
      const n = g.nodes[id];
      if (!n) return;
      const cabinet = n.params.cabinet ?? 0;
      const file = cabinet === CABINET_CUSTOM ? fileNameOf(n) : '';
      name.textContent = file || (CABINET_NAMES[cabinet] ?? '');
    });
    return field('Cabinet', name);
  }

  /** A parameter in a row: a bar to drag and a field to type in, or a menu. */
  private param(id: string, def: NodeTypeDef, p: ParamDef): HTMLElement {
    const { editor } = this;
    const look = lookOf(def.key, p);
    const valueIn = (g: Graph) => g.nodes[id]?.params[p.name] ?? p.default;
    if (look.kind !== 'knob') {
      const menu = select(
        look.names.map((name, i) => [String(i), name]),
        String(valueIn(editor.graph)),
        (v) => {
          editor.setParam(id, p.name, Number(v));
          editor.seal();
        },
      );
      this.refresh.push((g) => {
        menu.value = String(valueIn(g));
      });
      return field(p.label, menu);
    }

    // In the units the knob shows.
    const scale = look.scale ?? 1;
    const input = el('input', 'text-input inspector-number');
    input.type = 'number';
    input.min = String(p.min * scale);
    input.max = String(p.max * scale);
    input.step = 'any';
    input.setAttribute('aria-label', p.unit ? `${p.label} (${p.unit})` : p.label);
    const show = (g: Graph) => {
      input.value = rounded(valueIn(g) * scale);
    };
    input.addEventListener('change', () => {
      // An empty or unreadable field goes back to the value the node has.
      if (Number.isFinite(input.valueAsNumber)) {
        editor.setParam(id, p.name, input.valueAsNumber / scale);
        editor.seal();
      }
      show(editor.graph);
    });

    // For the pointer; the keyboard has the field.
    const bar = el('div', 'inspector-bar');
    bar.title = 'Drag to adjust. Double-click to reset.';
    const moveTo = (e: PointerEvent) => {
      const r = bar.getBoundingClientRect();
      const position = (e.clientX - r.left) / r.width;
      editor.setParam(id, p.name, fromPosition(p, position, look.taper));
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      bar.setPointerCapture(e.pointerId);
      moveTo(e);
    });
    bar.addEventListener('pointermove', (e) => {
      if (bar.hasPointerCapture(e.pointerId)) moveTo(e);
    });
    bar.addEventListener('lostpointercapture', () => {
      editor.seal();
    });
    bar.addEventListener('dblclick', () => {
      editor.setParam(id, p.name, p.default);
      editor.seal();
    });
    this.refresh.push((g) => {
      if (!this.isFocused(input)) show(g);
      const to = toPosition(p, valueIn(g), look.taper);
      const from = look.bipolar ? 0.5 : 0;
      bar.style.setProperty('--from', `${100 * Math.min(from, to)}%`);
      bar.style.setProperty('--to', `${100 * Math.max(from, to)}%`);
      bar.style.setProperty('--at', `${100 * to}%`);
    });

    const row = el('div', `inspector-param knob-wrap--${look.color ?? 'amber'}`);
    row.dataset.param = p.name;
    const label = el('span', 'inspector-label');
    label.textContent = p.label;
    const unit = el('span', 'inspector-unit');
    unit.textContent = p.unit;
    row.append(label, bar, input, unit);
    return row;
  }

  /** Sets the levels so that the model hears the guitar as loud as the captured gear did. */
  private calibration(id: string, model: ModelInfo): HTMLElement[] {
    const { gearType, inputLevelDbu, outputLevelDbu } = model;
    if (inputLevelDbu === null) return [];
    const level = el('input', 'text-input inspector-number');
    level.type = 'number';
    level.min = String(INTERFACE_DBU.min);
    level.max = String(INTERFACE_DBU.max);
    level.step = 'any';
    level.title =
      'The input level your audio interface clips at, from its specifications (“maximum input level”, at the gain you use)';
    const calibrate = button('CALIBRATE', () => {
      const dbu = this.models.interfaceDbu();
      if (dbu === null) return;
      this.editor.setParam(id, 'input_db', dbu - inputLevelDbu);
      // A pedal hands on the level it really puts out. An amp's would be a speaker's.
      if (gearType === 'pedal' && outputLevelDbu !== null) {
        this.editor.setParam(id, 'output_db', outputLevelDbu - dbu);
      }
      this.editor.seal();
    });
    calibrate.title =
      'Set the levels so that the model hears your guitar as loud as the real one would';
    const show = () => {
      const dbu = this.models.interfaceDbu();
      level.value = dbu === null ? '' : rounded(dbu);
      calibrate.disabled = dbu === null;
    };
    level.addEventListener('change', () => {
      const v = level.valueAsNumber;
      const { min, max } = INTERFACE_DBU;
      this.models.setInterfaceDbu(Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
      show();
    });
    show();
    return [section('Calibration', field('Interface (dBu)', level), calibrate)];
  }

  private forCable(g: Graph, id: string): HTMLElement[] {
    const c = g.cables[id];
    if (!c) return [];
    const { cat } = this.editor;
    const name = (end: End) => {
      const n = g.nodes[end.id];
      const jack = endInfo(g, cat, end)?.label ?? end.port;
      const owner = n ? nameOf(cat, n) : g.lanes[end.id]?.name;
      return `${owner ?? end.id} ${jack}`;
    };
    const unplug = button('', () => {
      this.editor.disconnect(id);
    });
    setLabel(unplug, 'unplug', 'UNPLUG');
    return [
      head('Cable', `${name(c.from)} → ${name(c.to)}`),
      section(
        '',
        hint(
          `${this.signalIn(g, c)} Right-click it to put a node into it, double-click to unplug.`,
        ),
        unplug,
      ),
    ];
  }

  private signalIn(g: Graph, c: Cable): string {
    const { cat } = this.editor;
    if (signalChannels(g, cat, c) === 1) return 'Mono.';
    const toMono = g.nodes[c.to.id] && endInfo(g, cat, c.to)?.channels === 1;
    return toMono ? 'Stereo, but goes into a mono jack: both sides become one.' : 'Stereo.';
  }
}

/** "1 lane", "3 lanes"; nothing for none. */
function count(n: number, what: string): string {
  return n === 0 ? '' : n === 1 ? `1 ${what}` : `${n} ${what}s`;
}

function rounded(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/** What is selected, and of what kind it is; and its switch, if it has one. */
function head(name: string, detail: string, kind?: IconName, power?: HTMLElement): HTMLElement {
  const e = el('div', 'inspector-head');
  const title = el('h3', 'inspector-name');
  title.textContent = name;
  const small = el('p', 'inspector-detail');
  small.textContent = detail;
  const text = el('div');
  text.append(title, small);
  if (kind) e.append(kindIcon(kind));
  e.append(text);
  if (power) e.append(power);
  return e;
}

/** A part of the panel, under a heading unless that is empty. */
function section(title: string, ...content: HTMLElement[]): HTMLElement {
  const e = el('div', 'inspector-section');
  if (title !== '') {
    const h = el('h4', 'inspector-heading');
    h.textContent = title;
    e.append(h);
  }
  e.append(...content);
  return e;
}

function hint(text: string): HTMLElement {
  const e = el('p', 'inspector-hint');
  e.textContent = text;
  return e;
}

/** A row with a label and what it is for. */
function field(label: string, control: HTMLElement): HTMLElement {
  const e = el('label', 'inspector-field');
  const span = el('span', 'inspector-label');
  span.textContent = label;
  e.append(span, control);
  return e;
}

function select(
  options: readonly (readonly [string, string])[],
  selected: string,
  onChange: (value: string) => void,
): HTMLSelectElement {
  const e = el('select', 'device-select rig-select');
  for (const [value, text] of options) e.append(new Option(text, value));
  e.value = selected;
  e.addEventListener('change', () => {
    onChange(e.value);
  });
  return e;
}

export function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', 'btn btn--ghost');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}
