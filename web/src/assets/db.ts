// The browser's database, with promises: where the library keeps its files on the web.

/** Opens a database once, and again if another tab closed it. */
export class Database {
  private opening: Promise<IDBDatabase> | null = null;

  /** `create` makes the stores, the first time. */
  constructor(
    private readonly name: string,
    private readonly create: (db: IDBDatabase) => void,
  ) {}

  open(): Promise<IDBDatabase> {
    const opening = (this.opening ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => {
        this.create(r.result);
      };
      r.onsuccess = () => {
        // Not in the way of a later version in another tab.
        r.result.onversionchange = () => {
          r.result.close();
          this.opening = null;
        };
        resolve(r.result);
      };
      r.onerror = () => {
        reject(storageError(r.error));
      };
    }));
    opening.catch(() => {
      this.opening = null; // try again next time
    });
    return opening;
  }
}

export function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(storageError(r.error));
    };
  });
}

export function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => {
      resolve();
    };
    t.onabort = () => {
      reject(storageError(t.error));
    };
  });
}

/**
 * Asks the browser not to clear the user's files when the disk gets full. It may say no, or ask
 * the user; the files are kept either way, for as long as there is room.
 */
export function keepStorage(): void {
  // Older browsers lack it.
  const storage = navigator.storage as Partial<StorageManager> | undefined;
  void storage?.persist?.().catch(() => false);
}

function storageError(cause: unknown): Error {
  const full = cause instanceof DOMException && cause.name === 'QuotaExceededError';
  return new Error(
    full ? 'the browser’s storage is full' : 'the browser’s storage is not available',
    { cause },
  );
}
