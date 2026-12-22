// The user's Neural Amp Modeler models (.nam files). Two keep them: `BrowserModels` (in the
// browser's storage) and `NativeModels` (the desktop app: a folder of files).

/** A NAM model's node type is this, then its id. */
export const NAM_PREFIX = 'nam:';

/** What is known about a model; everything but id and name is from the file, if it says. */
export interface ModelInfo {
  /** Depends on the file's contents alone, so a rig finds its models on another machine. */
  id: string;
  /** The file's name, without `.nam`. */
  name: string;
  /** The folder it is in, inside the library's; absent if it is in none. */
  folder?: string;
  /** `amp`, `pedal`, `pedal_amp`, `amp_cab`, `amp_pedal_cab`, `preamp` or `studio`. */
  gearType: string | null;
  gearMake: string | null;
  gearModel: string | null;
  modeledBy: string | null;
  /** Levels (dBu) at the captured gear's input and output for digital full scale. */
  inputLevelDbu: number | null;
  outputLevelDbu: number | null;
}

export interface ModelLibrary {
  /** The models, sorted by name. */
  list(): Promise<ModelInfo[]>;
  /** Adds a file; rejects if it is no model Klirr can play. */
  add(fileName: string, bytes: ArrayBuffer): Promise<ModelInfo>;
  /** Gets a model ready for the audio engine: from then on, a rig can use it. */
  load(id: string): Promise<void>;
  /** Deletes a model; absent where that is done elsewhere (in the folder). */
  remove?(id: string): Promise<void>;
  /** The folder the models are in, if they are in one. */
  folder?: {
    /** Where it is, as of the last `list`. */
    path(): string;
    /** Asks the user for another; false if they chose none. */
    choose(): Promise<boolean>;
    /** Shows it in the file manager. */
    open(): Promise<void>;
  };
}

/** A model's name, from its file's. */
export function modelName(fileName: string): string {
  return (
    fileName
      .replace(/\.nam$/i, '')
      .trim()
      .slice(0, 100) || 'Model'
  );
}

export function byName(a: ModelInfo, b: ModelInfo): number {
  return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
}

/** Reads what is known about a model, from storage or the native side; null if it is none. */
export function modelInfo(raw: unknown): ModelInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^[0-9a-f]{32}$/.test(r.id)) return null;
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    id: r.id,
    name: modelName(text(r.name) ?? ''),
    ...(typeof r.folder === 'string' && r.folder !== '' && { folder: r.folder }),
    gearType: text(r.gearType),
    gearMake: text(r.gearMake),
    gearModel: text(r.gearModel),
    modeledBy: text(r.modeledBy),
    inputLevelDbu: number(r.inputLevelDbu),
    outputLevelDbu: number(r.outputLevelDbu),
  };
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
