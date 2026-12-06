// The browser's model library: the files in IndexedDB. They never leave the computer.

import { loadWasm } from '../audio/engine';
import { instantiate, prepareModel, readModelInfo, type KlirrExports } from '../audio/dsp';
import { byName, modelInfo, modelName, type ModelInfo, type ModelLibrary } from './types';

const DB = 'klirr-models';
/** What is known about the models, apart from the files: listing them reads no file. */
const INFO = 'info';
const FILES = 'files';

/** Takes models for the rig, prepared for the audio thread. */
export interface ModelEngine {
  addModel(id: string, prepared: Uint8Array): void;
}

export class BrowserModels implements ModelLibrary {
  private db: Promise<IDBDatabase> | null = null;
  private wasm: Promise<KlirrExports> | null = null;

  constructor(private readonly engine: ModelEngine) {}

  async list(): Promise<ModelInfo[]> {
    const t = (await this.open()).transaction(INFO);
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
    const t = (await this.open()).transaction([INFO, FILES], 'readwrite');
    t.objectStore(INFO).put(info);
    t.objectStore(FILES).put(bytes, info.id);
    await done(t);
    return info;
  }

  async load(id: string): Promise<void> {
    const t = (await this.open()).transaction(FILES);
    const bytes: unknown = await result(t.objectStore(FILES).get(id));
    if (!(bytes instanceof ArrayBuffer)) throw new Error('the file is gone');
    this.engine.addModel(id, await this.inWasm((x) => prepareModel(x, new Uint8Array(bytes))));
  }

  async remove(id: string): Promise<void> {
    const t = (await this.open()).transaction([INFO, FILES], 'readwrite');
    t.objectStore(INFO).delete(id);
    t.objectStore(FILES).delete(id);
    await done(t);
  }

  private open(): Promise<IDBDatabase> {
    const opening = (this.db ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(INFO, { keyPath: 'id' });
        r.result.createObjectStore(FILES);
      };
      r.onsuccess = () => {
        // Not in the way of a later version in another tab.
        r.result.onversionchange = () => {
          r.result.close();
          this.db = null;
        };
        resolve(r.result);
      };
      r.onerror = () => {
        reject(storageError(r.error));
      };
    }));
    opening.catch(() => {
      this.db = null; // try again next time
    });
    return opening;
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

function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(storageError(r.error));
    };
  });
}

function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => {
      resolve();
    };
    t.onabort = () => {
      reject(storageError(t.error));
    };
  });
}

function storageError(cause: unknown): Error {
  const full = cause instanceof DOMException && cause.name === 'QuotaExceededError';
  return new Error(
    full ? 'the browser’s storage is full' : 'the browser’s storage is not available',
    { cause },
  );
}
