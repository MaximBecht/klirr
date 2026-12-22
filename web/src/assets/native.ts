// The desktop app's sound files: in the folder of the library, read by the native side.

import { invoke } from '@tauri-apps/api/core';
import { byFileName, soundFile, type SoundFile, type SoundKind, type SoundStore } from './sounds';

export class NativeSounds implements SoundStore {
  /** In the folder that `NativeModels.list` was asked for last. */
  async list(): Promise<SoundFile[]> {
    const all = await call<unknown[]>('list_sounds');
    return all
      .map(soundFile)
      .filter((f) => f !== null)
      .sort(byFileName);
  }

  async add(kind: SoundKind, name: string, bytes: ArrayBuffer): Promise<SoundFile> {
    // As raw bytes, not as a JSON array of numbers. Headers are ASCII only.
    const headers = { 'x-kind': kind, 'x-name': encodeURIComponent(name) };
    const file = soundFile(await call('import_sound', new Uint8Array(bytes), { headers }));
    if (!file) throw new Error('the library did not take it');
    return file;
  }

  read({ kind, id }: SoundFile): Promise<ArrayBuffer> {
    return call('read_sound', { kind, id });
  }
}

/** Shows a file of the library in the file manager: a sound, or without a kind a NAM model. */
export function revealFile(kind: SoundKind | null, id: string): Promise<void> {
  return call('reveal_file', { kind, id });
}

async function call<T>(...args: Parameters<typeof invoke>): Promise<T> {
  try {
    return await invoke<T>(...args);
  } catch (err) {
    throw new Error(String(err), { cause: err });
  }
}
