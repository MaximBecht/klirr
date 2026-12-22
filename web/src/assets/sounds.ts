// The user's sound files: impulse responses for cabinets, and samples. Two keep them:
// `BrowserSounds` (in the browser's storage) and `NativeSounds` (the desktop app: the folder that
// has the NAM models too). They are what the user added, as it was: nothing is ever uploaded.

import { wavSeconds } from '../audio/wav';

export type SoundKind = 'ir' | 'sample';

export interface SoundFile {
  /** Depends on the file's contents alone, so a rig finds its files on another machine. */
  id: string;
  kind: SoundKind;
  /** The file's name. */
  name: string;
  /** The folder it is in, inside the library's; absent if it is in none. */
  folder?: string;
  /** In bytes. */
  size: number;
  /** How long it plays; null if that is not known without decoding it. */
  seconds: number | null;
}

export interface SoundStore {
  /** The files, sorted by name. */
  list(): Promise<SoundFile[]>;
  /** Keeps a file, unless it is there already, under whatever name. */
  add(kind: SoundKind, name: string, bytes: ArrayBuffer): Promise<SoundFile>;
  read(file: SoundFile): Promise<ArrayBuffer>;
  /** Deletes a file; absent where that is done elsewhere (in the folder). */
  remove?(file: SoundFile): Promise<void>;
}

/** What nodes have in their settings for a file: letters and digits, for any engine. */
export function soundKey({ id }: Pick<SoundFile, 'id'>): string {
  return `file-${id}`;
}

/** The id of a file with these bytes (the desktop app's native side has the same). */
export async function soundId(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash, 0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Impulse responses are short: a longer .wav is a recording to play, as is any other format. */
export const IR_SECONDS = 3;

/** What a file is probably for. */
export function guessKind(name: string, bytes: ArrayBuffer): SoundKind {
  const seconds = /\.wav$/i.test(name) ? (wavSeconds(bytes) ?? 0) : Infinity;
  return seconds < IR_SECONDS ? 'ir' : 'sample';
}

export function byFileName(a: SoundFile, b: SoundFile): number {
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
    (a.id < b.id ? -1 : 1)
  );
}

/** Reads what is known about a file, from storage or the native side; null if it is none. */
export function soundFile(raw: unknown): SoundFile | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { id, kind, name, folder, size, seconds } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null;
  if (kind !== 'ir' && kind !== 'sample') return null;
  const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  return {
    id,
    kind,
    name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : 'Sound',
    ...(typeof folder === 'string' && folder !== '' && { folder }),
    size: number(size) ?? 0,
    seconds: number(seconds),
  };
}
