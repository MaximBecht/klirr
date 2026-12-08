// The bar under the canvas: what is selected, its model and settings, exact values.

import {
  activeParams,
  endInfo,
  hasFootswitch,
  MAX_JACK_LABEL,
  MAX_LANE_NAME,
  signalChannels,
  type Cable,
  type End,
  type Graph,
  type GraphNode,
  spareJacks,
  type Lane,
} from '../graph';
import { el } from '../ui/knob';
import { NAM_PREFIX, type ModelInfo } from '../models/types';
import type { SavedLane } from '../presets';
import {
  canBeStereo,
  canBypass,
  lookOf,
  missingNote,
  MIX_INPUTS,
  nameOf,
  NODE_NOTES,
  STEREO,
} from './catalogue';
import type { RigEditor } from './editor';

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
  /** What the bar was built for; it is rebuilt when this changes. */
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
    }
    for (const f of this.refresh) f(g);
  }

  /** Builds the bar anew: the node types changed. */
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
    if (counts.length > 0) {
      const actions = this.actions();
      if (lanes.size > 0) actions.prepend(this.ungroupButton());
      return [title(counts.join(', '), 'Selected'), actions];
    }
    return [hint('Select a node, a lane or a cable to see its settings.')];
  }

  private canBypassLane(lane: Lane): boolean {
    return hasFootswitch(this.editor.graph, this.editor.cat, lane);
  }

  private forLane(lane: Lane): HTMLElement[] {
    const { editor } = this;
    const { id, jacks } = lane;
    const head = title('', 'Lane');
    const name = this.textField(
      MAX_LANE_NAME,
      (g) => g.lanes[id]?.name,
      (text) => {
        editor.renameLane(id, text);
      },
    );
    const out = [head, field('Name', name)];
    for (const { id: jack, dir } of jacks) {
      const label = this.textField(
        MAX_JACK_LABEL,
        (g) => g.lanes[id]?.jacks.find((j) => j.id === jack)?.label,
        (text) => {
          editor.renameJack(id, jack, text);
        },
      );
      label.classList.add('rig-jack-name');
      const remove = button('×', () => {
        editor.removeJack(id, jack);
      });
      remove.title = 'Remove this jack';
      remove.classList.add('rig-remove');
      this.refresh.push((g) => {
        const now = g.lanes[id]?.jacks.find((j) => j.id === jack);
        remove.setAttribute('aria-label', `Remove jack ${now?.label ?? jack}`);
      });
      const pair = el('div', 'rig-jack-field');
      pair.append(field(dir === 'in' ? 'Input' : 'Output', label), remove);
      out.push(pair);
    }
    if (this.canBypassLane(lane)) {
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
      menu.title =
        'What echoes in the lane do when it is bypassed. Cut off, it also takes no computing time.';
      out.push(field('When bypassed', menu));
    }
    const spare = button('REMOVE UNUSED JACKS', () => {
      editor.removeSpareJacks(id);
    });
    spare.title = 'Remove the jacks that nothing is plugged into';
    this.refresh.push((g) => {
      spare.hidden = spareJacks(g, id).length === 0;
    });
    const open = button('', () => {
      editor.toggleLane(id);
    });
    const save = button('', () => {
      const lane = editor.graph.lanes[id];
      if (!lane) return;
      this.library.save(lane.name, editor.storedLane(id));
      this.render();
    });
    save.title = 'Keep this lane, to add it to any rig';
    this.refresh.push((g) => {
      const lane = g.lanes[id];
      if (!lane) return;
      const strong = head.querySelector('strong');
      if (strong) strong.textContent = lane.name;
      open.textContent = lane.collapsed ? 'OPEN' : 'CLOSE';
      save.textContent = this.library.has(lane.name) ? 'UPDATE SAVED LANE' : 'SAVE LANE';
    });
    const actions = this.actions();
    actions.prepend(
      button('+ IN', () => {
        editor.addJack(id, 'in');
      }),
      button('+ OUT', () => {
        editor.addJack(id, 'out');
      }),
      spare,
      open,
      save,
      this.ungroupButton(),
    );
    if (this.canBypassLane(lane)) actions.prepend(this.bypassButton(id, 'BYPASS'));
    return [...out, actions];
  }

  private bypassButton(id: string, label: string): HTMLButtonElement {
    const b = button(label, () => {
      this.editor.toggleBypass(id);
    });
    this.refresh.push((g) => {
      const bypass = (g.nodes[id] ?? g.lanes[id])?.bypass === true;
      b.setAttribute('aria-pressed', String(bypass));
      b.classList.toggle('active', bypass);
    });
    return b;
  }

  /** A field for a name that must not be empty. */
  private textField(
    max: number,
    get: (g: Graph) => string | undefined,
    set: (text: string) => void,
  ): HTMLInputElement {
    const input = el('input', 'text-input rig-text');
    input.type = 'text';
    input.maxLength = max;
    input.addEventListener('change', () => {
      set(input.value);
      input.value = get(this.editor.graph) ?? '';
    });
    this.refresh.push((g) => {
      if (document.activeElement !== input) input.value = get(g) ?? '';
    });
    return input;
  }

  private ungroupButton(): HTMLButtonElement {
    const b = button('UNGROUP', () => {
      this.editor.ungroup();
    });
    b.title = 'Dissolve the lane; what is in it stays (Ctrl+Shift+G)';
    return b;
  }

  private forNode(n: GraphNode): HTMLElement[] {
    const { cat } = this.editor;
    const def = cat.get(n.type);
    if (!def) return [title(nameOf(cat, n), missingNote(n.type)), this.actions()];
    const nam = n.type.startsWith(NAM_PREFIX)
      ? this.models.info(n.type.slice(NAM_PREFIX.length))
      : undefined;
    const category = CATEGORY_NAMES[def.category];
    const out = [title(def.label, nam ? `${category} · ${describe(nam)}` : category)];
    const models = cat.inCategory(def.category);
    if (models.length > 1) {
      const menu = select(
        models.map((m) => [m.key, m.label]),
        def.key,
        (type) => {
          this.editor.switchType(n.id, type);
        },
      );
      out.push(field('Model', menu));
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
      out.push(field('Inputs', menu));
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
      out.push(field('Channels', menu));
    }
    for (const p of activeParams(def, n.config)) {
      const look = lookOf(def.key, p);
      if (look.kind !== 'knob') continue;
      // In the units the knob shows.
      const scale = look.scale ?? 1;
      const shown = (node: GraphNode) => rounded((node.params[p.name] ?? p.default) * scale);
      const input = el('input', 'text-input rig-number');
      input.type = 'number';
      input.min = String(p.min * scale);
      input.max = String(p.max * scale);
      input.step = 'any';
      input.addEventListener('change', () => {
        // An empty or unreadable field goes back to the value the node has.
        if (Number.isFinite(input.valueAsNumber)) {
          this.editor.setParam(n.id, p.name, input.valueAsNumber / scale);
          this.editor.seal();
        }
        const now = this.editor.graph.nodes[n.id];
        if (now) input.value = shown(now);
      });
      this.refresh.push((g) => {
        const node = g.nodes[n.id];
        if (node && document.activeElement !== input) input.value = shown(node);
      });
      out.push(field(p.unit ? `${p.label} (${p.unit})` : p.label, input));
    }
    if (nam) out.push(...this.calibration(n.id, nam));
    const about = NODE_NOTES[n.type];
    if (about !== undefined) out.push(hint(about));
    const actions = this.actions();
    if (canBypass(def)) {
      const label = def.category === 'analyzer' ? 'FREEZE' : 'BYPASS';
      actions.prepend(this.bypassButton(n.id, label));
    }
    return [...out, actions];
  }

  /** Sets the levels so that the model hears the guitar as loud as the captured gear did. */
  private calibration(id: string, model: ModelInfo): HTMLElement[] {
    const { gearType, inputLevelDbu, outputLevelDbu } = model;
    if (inputLevelDbu === null) return [];
    const level = el('input', 'text-input rig-number');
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
    return [field('Interface (dBu)', level), calibrate];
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
    const actions = el('div', 'rig-actions');
    actions.append(
      button('UNPLUG', () => {
        this.editor.disconnect(id);
      }),
    );
    return [
      title('Cable', `${name(c.from)} → ${name(c.to)}`),
      hint(`${this.signalIn(g, c)} Right-click it to put a node into it, double-click to unplug.`),
      actions,
    ];
  }

  private signalIn(g: Graph, c: Cable): string {
    const { cat } = this.editor;
    if (signalChannels(g, cat, c) === 1) return 'Mono.';
    const toMono = g.nodes[c.to.id] && endInfo(g, cat, c.to)?.channels === 1;
    return toMono ? 'Stereo, but goes into a mono jack: both sides become one.' : 'Stereo.';
  }

  /** What can be done with whatever nodes and lanes are selected. */
  private actions(): HTMLElement {
    const actions = el('div', 'rig-actions');
    const group = button('GROUP', () => {
      this.editor.group();
    });
    group.title = 'Pack into a new lane (Ctrl+G)';
    actions.append(
      group,
      button('DUPLICATE', () => {
        this.editor.duplicate();
      }),
      button('DELETE', () => {
        this.editor.removeSelected();
      }),
    );
    return actions;
  }
}

/** What a NAM model is, in a few words. */
export function describe(m: ModelInfo): string {
  // Some files have the whole name in both.
  const gear = new Set([m.gearMake, m.gearModel].filter((t) => t !== null));
  return [
    ...(hasCab(m) ? ['with cabinet'] : []),
    [...gear].join(' ') || 'NAM model',
    ...(m.modeledBy === null ? [] : [`by ${m.modeledBy}`]),
  ].join(' · ');
}

/** Whether a capture has its cabinet in it, so that it needs none after it. */
export function hasCab(m: ModelInfo): boolean {
  return m.gearType?.includes('cab') ?? false;
}

/** "1 lane", "3 lanes"; nothing for none. */
function count(n: number, what: string): string {
  return n === 0 ? '' : n === 1 ? `1 ${what}` : `${n} ${what}s`;
}

function rounded(v: number): string {
  return String(Math.round(v * 100) / 100);
}

function title(name: string, detail: string): HTMLElement {
  const e = el('div', 'rig-selected');
  const strong = el('strong');
  strong.textContent = name;
  const small = el('span');
  small.textContent = detail;
  if (name)
    e.title = `${name}
${detail}`; // they may be too long to show
  e.append(strong, small);
  return e;
}

function hint(text: string): HTMLElement {
  const e = el('p', 'rig-hint');
  e.textContent = text;
  return e;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const e = el('label', 'rig-field');
  const span = el('span');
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
