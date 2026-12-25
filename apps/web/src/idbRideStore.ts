/** IndexedDB implementation of RideRecordStore: `rides` (full records) + `summaries`. */
import type { RideListItem } from '../../desktop/src/shared/contract';
import type { RideRecordStore, StoredRide } from './rideRepository';

const DB_NAME = 'freilauf';
/**
 * 2: the `scenery` store (route scenery, docs/adr/0011-osm-scenery.md).
 * 3: `sceneryParts` (sections of unfinished imports, docs/adr/0019).
 */
const DB_VERSION = 3;
const RIDES = 'rides';
const SUMMARIES = 'summaries';
export const SCENERY = 'scenery';
export const SCENERY_PARTS = 'sceneryParts';

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

export function openRideDatabase(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  const req = factory.open(DB_NAME, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(RIDES)) db.createObjectStore(RIDES, { keyPath: 'id' });
    if (!db.objectStoreNames.contains(SUMMARIES))
      db.createObjectStore(SUMMARIES, { keyPath: 'id' });
    if (!db.objectStoreNames.contains(SCENERY))
      db.createObjectStore(SCENERY, { keyPath: 'routeId' });
    if (!db.objectStoreNames.contains(SCENERY_PARTS))
      db.createObjectStore(SCENERY_PARTS, { keyPath: ['routeId', 'key'] });
  };
  return request(req);
}

export class IndexedDbRideRecordStore implements RideRecordStore {
  readonly #db: Promise<IDBDatabase>;

  constructor(db: Promise<IDBDatabase> = openRideDatabase()) {
    this.#db = db;
  }

  async put(record: StoredRide, summary: RideListItem): Promise<void> {
    const tx = (await this.#db).transaction([RIDES, SUMMARIES], 'readwrite');
    tx.objectStore(RIDES).put(record);
    tx.objectStore(SUMMARIES).put(summary);
    await done(tx);
  }

  async get(id: string): Promise<StoredRide | undefined> {
    const tx = (await this.#db).transaction(RIDES, 'readonly');
    return (await request(tx.objectStore(RIDES).get(id))) as StoredRide | undefined;
  }

  async listSummaries(): Promise<RideListItem[]> {
    const tx = (await this.#db).transaction(SUMMARIES, 'readonly');
    return (await request(tx.objectStore(SUMMARIES).getAll())) as RideListItem[];
  }

  async delete(id: string): Promise<void> {
    const tx = (await this.#db).transaction([RIDES, SUMMARIES], 'readwrite');
    tx.objectStore(RIDES).delete(id);
    tx.objectStore(SUMMARIES).delete(id);
    await done(tx);
  }
}
