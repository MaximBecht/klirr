// The browser's model library: the files in IndexedDB. They never leave the computer.

import { Database, done, keepStorage, result } from '../assets/db';
import { loadWasm } from '../audio/engine';
import { instantiate, prepareModel, readModelInfo, type KlirrExports } from '../audio/dsp';
import { byName, modelInfo, modelName, type ModelInfo, type ModelLibrary } from './types';

/** What is known about the models, apart from the files: listing them reads no file. */
const INFO = 'info';
const FILES = 'files';

/** Takes models for the rig, prepared for the audio thread. */
export interface ModelEngine {
  addModel(id: string, prepared: Uint8Array): void;
}

export class BrowserModels implements ModelLibrary {
  private readonly db = new Database('klirr-models', (db) => {
    db.createObjectStore(INFO, { keyPath: 'id' });
    db.createObjectStore(FILES);
  });
  private wasm: Promise<KlirrExports> | null = null;

  constructor(private readonly engine: ModelEngine) {}

  async list(): Promise<ModelInfo[]> {
    const t = (await this.db.open()).transaction(INFO);
    const all: unknown[] = await result(t.objectStore(INFO).getAll());
    return all
      .map(modelInfo)
      .filter((m) => m !== null)
      .sort(byName);
  }

  async add(fileName: string, bytes: ArrayBuffer): Promise<ModelInfo> {
    const raw = await this.inWasm((x) => readModelInfo(x, new Uint8Array(bytes)));
    const info = modelInfo({
      ...(JSON.parse(new TextDecoder().decode(raw)) as object),
      name: modelName(fileName),
    });
    if (!info) throw new Error('the engine does not know the model');
    const t = (await this.db.open()).transaction([INFO, FILES], 'readwrite');
    t.objectStore(INFO).put(info);
    t.objectStore(FILES).put(bytes, info.id);
    await done(t);
    keepStorage();
    return info;
  }

  async load(id: string): Promise<void> {
    const t = (await this.db.open()).transaction(FILES);
    const bytes: unknown = await result(t.objectStore(FILES).get(id));
    if (!(bytes instanceof ArrayBuffer)) throw new Error('the file is gone');
    this.engine.addModel(id, await this.inWasm((x) => prepareModel(x, new Uint8Array(bytes))));
  }

  async remove(id: string): Promise<void> {
    const t = (await this.db.open()).transaction([INFO, FILES], 'readwrite');
    t.objectStore(INFO).delete(id);
    t.objectStore(FILES).delete(id);
    await done(t);
  }

  /** Runs `f` with an engine of the main thread's own, for what takes too long elsewhere. */
  private async inWasm<T>(f: (x: KlirrExports) => T): Promise<T> {
    this.wasm ??= loadWasm().then(instantiate);
    try {
      return f(await this.wasm);
    } catch (err) {
      // After a crash the instance is not to be trusted.
      if (err instanceof WebAssembly.RuntimeError) {
        this.wasm = null;
        throw new Error('the engine could not read it', { cause: err });
      }
      throw err;
    }
  }
}
