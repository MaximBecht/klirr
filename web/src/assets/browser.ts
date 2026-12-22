// The browser's sound files: in IndexedDB. They never leave the computer.

import { wavSeconds } from '../audio/wav';
import { Database, done, keepStorage, result } from './db';
import {
  byFileName,
  soundFile,
  soundId,
  type SoundFile,
  type SoundKind,
  type SoundStore,
} from './sounds';

/** What is known about the files, apart from the files: listing them reads none. */
const INFO = 'info';
const FILES = 'files';

export class BrowserSounds implements SoundStore {
  private readonly db = new Database('klirr-sounds', (db) => {
    db.createObjectStore(INFO, { keyPath: ['kind', 'id'] });
    db.createObjectStore(FILES);
  });

  async list(): Promise<SoundFile[]> {
    const t = (await this.db.open()).transaction(INFO);
    const all: unknown[] = await result(t.objectStore(INFO).getAll());
    return all
      .map(soundFile)
      .filter((f) => f !== null)
      .sort(byFileName);
  }

  async add(kind: SoundKind, name: string, bytes: ArrayBuffer): Promise<SoundFile> {
    const id = await soundId(bytes);
    const file = soundFile({ id, kind, name, size: bytes.byteLength, seconds: wavSeconds(bytes) });
    if (!file) throw new Error('the file has no name');
    const t = (await this.db.open()).transaction([INFO, FILES], 'readwrite');
    const known = soundFile(await result<unknown>(t.objectStore(INFO).get([kind, id])));
    if (known) return known;
    t.objectStore(INFO).put(file);
    t.objectStore(FILES).put(bytes, [kind, id]);
    await done(t);
    keepStorage();
    return file;
  }

  async read({ kind, id }: SoundFile): Promise<ArrayBuffer> {
    const t = (await this.db.open()).transaction(FILES);
    const bytes: unknown = await result(t.objectStore(FILES).get([kind, id]));
    if (!(bytes instanceof ArrayBuffer)) throw new Error('the file is gone');
    return bytes;
  }

  async remove({ kind, id }: SoundFile): Promise<void> {
    const t = (await this.db.open()).transaction([INFO, FILES], 'readwrite');
    t.objectStore(INFO).delete([kind, id]);
    t.objectStore(FILES).delete([kind, id]);
    await done(t);
  }
}
