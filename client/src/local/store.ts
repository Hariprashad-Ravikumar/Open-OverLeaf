/** The browser's own database. One table holds everything; the first part of a key says what a record is. */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  /** Every record whose key starts with this. */
  list<T>(prefix: string): Promise<[string, T][]>;
  keys(prefix: string): Promise<string[]>;
  /** Writes and deletes together, or not at all. `undefined` deletes. */
  save(changes: Record<string, unknown>): Promise<void>;
}

const range = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);
const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

export async function openStore(name = 'open-overleaf'): Promise<Store> {
  const asked = indexedDB.open(name, 1);
  asked.onupgradeneeded = () => asked.result.createObjectStore('all');
  const db = await done(asked);
  const table = () => db.transaction('all').objectStore('all');
  return {
    get: (key) => done(table().get(key)),
    keys: async (prefix) => (await done(table().getAllKeys(range(prefix)))) as string[],
    async list<T>(prefix: string) {
      const t = table();
      const [keys, values] = await Promise.all([done(t.getAllKeys(range(prefix))), done(t.getAll(range(prefix)))]);
      return keys.map((k, i) => [k as string, values[i] as T] as [string, T]);
    },
    save: (changes) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction('all', 'readwrite');
        const t = tx.objectStore('all');
        for (const [k, v] of Object.entries(changes)) {
          if (v === undefined) t.delete(k);
          else t.put(v, k);
        }
        // Without this the browser may give up on it when the tab closes.
        tx.commit?.();
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () =>
          reject(
            tx.error?.name === 'QuotaExceededError'
              ? new Error('This browser has no room left for your projects. Download a copy, then delete some.')
              : tx.error,
          );
      }),
  };
}

/** For tests, and for browsers that refuse to keep anything. */
export function memoryStore(): Store {
  const all = new Map<string, unknown>();
  const keys = (prefix: string) => [...all.keys()].filter((k) => k.startsWith(prefix)).sort();
  return {
    get: async <T>(key: string) => structuredClone(all.get(key)) as T | undefined,
    keys: async (prefix) => keys(prefix),
    list: async <T>(prefix: string) => keys(prefix).map((k) => [k, structuredClone(all.get(k))] as [string, T]),
    async save(changes) {
      for (const [k, v] of Object.entries(changes)) {
        if (v === undefined) all.delete(k);
        else all.set(k, structuredClone(v));
      }
    },
  };
}
