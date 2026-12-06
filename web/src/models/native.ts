// The desktop app's model library: a folder of .nam files, read by the native side.

import { invoke } from '@tauri-apps/api/core';
import { byName, modelInfo, type ModelInfo, type ModelLibrary } from './types';

export class NativeModels implements ModelLibrary {
  private path = '';

  /** `chosen` is the folder the user chose, null for the app's own; `choose` keeps another. */
  constructor(
    private readonly chosen: () => string | null,
    private readonly choose: (folder: string) => void,
  ) {}

  readonly folder = {
    path: () => this.path,
    choose: async () => {
      const folder = await call<string | null>('choose_model_folder');
      if (folder === null) return false;
      this.choose(folder);
      return true;
    },
    open: () => call<undefined>('open_model_folder'),
  };

  async list(): Promise<ModelInfo[]> {
    const { folder, models } = await call<{ folder: string; models: unknown[] }>('list_models', {
      folder: this.chosen(),
    });
    this.path = folder;
    return models
      .map(modelInfo)
      .filter((m) => m !== null)
      .sort(byName);
  }

  async add(fileName: string, bytes: ArrayBuffer): Promise<ModelInfo> {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (err) {
      throw new Error('not a valid .nam file', { cause: err });
    }
    const info = modelInfo(await call('import_model', { name: fileName, text }));
    if (!info) throw new Error('the engine does not know the model');
    return info;
  }

  load(id: string): Promise<void> {
    return call('load_model', { id });
  }
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw new Error(String(err), { cause: err });
  }
}
