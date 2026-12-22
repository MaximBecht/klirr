// The node types a graph can hold. The app registers them; the graph core knows none itself.

import type { Config, ConfigValue, PortSpec, Size } from './types';

/**
 * What a node is, for the editor: Input and Output nodes start and end chains, the others
 * sit in between. A node switches models only within its category.
 */
export type Category = 'input' | 'output' | 'amp' | 'pedal' | 'cab' | 'utility' | 'analyzer';

export interface ParamDef {
  /** Stable machine name, as stored in graphs and sent to the engine. */
  name: string;
  label: string;
  min: number;
  max: number;
  default: number;
  unit: string;
  /** Takes only whole numbers (selectors, switches). */
  stepped: boolean;
  /**
   * Whether a node with this config has the parameter (a mixer has a level for each input).
   * Leave out when it always does. A node keeps the value of a parameter it lacks for now.
   */
  when?: (config: Config) => boolean;
}

export interface NodeTypeDef {
  /** Stable key, as stored in graphs. */
  key: string;
  /** Name shown on the node and in menus. */
  label: string;
  category: Category;
  /** The jacks, which may depend on the node's config (mono/stereo, number of inputs). */
  ports: (config: Config) => readonly PortSpec[];
  params: readonly ParamDef[];
  /**
   * Which inputs feed which outputs, as `[input id, output id]` pairs. Leave out when every
   * input feeds every output (most nodes). An amp with an effects loop lists `in` → `send`,
   * `in` → `out` and `return` → `out`.
   */
  routes?: readonly (readonly [string, string])[];
  /**
   * Config flag that is true while a signal that comes in is stereo, and false while all are mono:
   * the editor sees to it. For a type that must not change the signal.
   */
  followsSignal?: string;
  /** What a node can be told to do, as the engine calls it: presses of buttons, not settings. */
  actions?: readonly string[];
  /**
   * The node holds sound that must not get lost (a recorded loop): the engine gets it even when it
   * is unplugged, and it is heard without an Input.
   */
  holdsSound?: true;
  /** Every config key the type uses, with its default. */
  defaultConfig: Config;
  /**
   * Config that a node starts with when it is added, where that is not the default. The default
   * is what a stored node gets that lacks a key, so it must not change how old rigs sound.
   */
  newConfig?: Config;
  /**
   * Config that every node of the type has, whatever it had as another type, and that the
   * engine is not told. It stays on a node whose type is missing: a name to show it by.
   */
  fixedConfig?: Config;
  /** Keys of `defaultConfig` that the engine is not told: a file's name, to show it by. */
  editorOnly?: readonly string[];
  /** Size of the node's face; when absent, `geometry.nodeSize` picks one. */
  size?: Size | ((config: Config) => Size);
}

/** The parameters a node of this type and config has. */
export function activeParams(def: NodeTypeDef, config: Config): ParamDef[] {
  return def.params.filter((p) => p.when?.(config) ?? true);
}

/** The node types that switch a lane on and off in the engine (see footswitch.ts). */
export interface LaneSwitch {
  /** Sends what comes into the lane through it or past it: the type, its jacks, its position. */
  split: {
    type: string;
    input: string;
    lane: string;
    past: string;
    params: (on: boolean) => Readonly<Record<string, number>>;
  };
  /** Brings both ways together again. */
  join: { type: string; lane: string; past: string; output: string };
  /** The config that makes either mono or stereo. */
  config: (stereo: boolean) => Config;
}

export class Catalogue {
  private readonly types = new Map<string, NodeTypeDef>();

  constructor(
    defs: readonly NodeTypeDef[] = [],
    /** Without it, no lane has a footswitch. */
    readonly laneSwitch: LaneSwitch | null = null,
  ) {
    for (const d of defs) this.register(d);
  }

  /** Adds a type, or replaces the one with the same key (a model list that changed). */
  register(def: NodeTypeDef): void {
    this.types.set(def.key, def);
  }

  unregister(key: string): void {
    this.types.delete(key);
  }

  get(key: string): NodeTypeDef | undefined {
    return this.types.get(key);
  }

  /** Types of a category, in registration order: the menu a node switches models from. */
  inCategory(category: Category): NodeTypeDef[] {
    return [...this.types.values()].filter((d) => d.category === category);
  }

  all(): NodeTypeDef[] {
    return [...this.types.values()];
  }
}

/** A value clamped to the parameter's range (and rounded if stepped); NaN gives the default. */
export function sanitiseParam(def: ParamDef, value: number): number {
  if (Number.isNaN(value)) return def.default;
  const v = Math.min(def.max, Math.max(def.min, value));
  return def.stepped ? Math.round(v) : v;
}

/** Every parameter of `def`, taken from `from` where it has a usable value, else the default. */
export function paramsFor(
  def: NodeTypeDef,
  from: Readonly<Record<string, number>> = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of def.params) {
    const v = from[p.name];
    out[p.name] = typeof v === 'number' ? sanitiseParam(p, v) : p.default;
  }
  return out;
}

/** Every config key of `def`, taken from `from` where the type matches the default's. */
export function configFor(def: NodeTypeDef, from: Config = {}): Record<string, ConfigValue> {
  const out: Record<string, ConfigValue> = {};
  for (const [key, dflt] of Object.entries(def.defaultConfig)) {
    const v = from[key];
    out[key] = v !== undefined && typeof v === typeof dflt ? v : dflt;
  }
  return { ...out, ...def.fixedConfig };
}
