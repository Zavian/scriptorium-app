/**
 * idb.js -- a very small key/value store on top of IndexedDB.
 *
 * WHY INDEXEDDB AND NOT localStorage
 * localStorage holds strings and is capped at roughly 5 MB per origin. A single
 * background image dropped onto a handout is routinely 2-4 MB, and base64 adds
 * a third on top, so the first real document would exceed the quota -- and
 * localStorage signals that by *throwing on write*, which is the worst possible
 * moment to discover it. IndexedDB stores Blobs natively (no base64 inflation),
 * has a quota measured in hundreds of megabytes, and is asynchronous, so a
 * large autosave does not block the render loop.
 *
 * WHY NOT A WRAPPER LIBRARY
 * Decision 6: no dependencies. The whole of IndexedDB we need is "put a value
 * under a key, get it back, delete it", which is the forty lines below.
 *
 * EVERY CALL CAN FAIL, AND FAILING IS NORMAL. Private windows, a full disk,
 * "clear site data", a corrupt database and Safari's storage eviction all
 * surface here. So every function resolves rather than rejects, reads return a
 * fallback, and writes report a boolean. A tool that loses the document is bad;
 * a tool that refuses to open because it could not read a preference is worse.
 */

const DB_NAME = 'scriptorium';
const DB_VERSION = 1;

/** Object stores. Separate so clearing a document never touches preferences. */
export const STORE_DOCUMENTS = 'documents';
export const STORE_PREFS = 'prefs';

/** @type {?Promise<?IDBDatabase>} one connection, opened lazily, reused. */
let connection = null;

/** Set once we know the database is unusable, so we stop retrying per call. */
let unavailableReason = null;

/**
 * @returns {Promise<?IDBDatabase>} null when storage is unavailable.
 */
function openDatabase() {
  if (unavailableReason) return Promise.resolve(null);
  if (connection) return connection;

  connection = new Promise((resolve) => {
    let request;
    try {
      if (!globalThis.indexedDB) throw new Error('IndexedDB is not available in this browser');
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      // Thrown synchronously by some browsers in private mode.
      fail(error.message);
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) db.createObjectStore(STORE_DOCUMENTS);
      if (!db.objectStoreNames.contains(STORE_PREFS)) db.createObjectStore(STORE_PREFS);
    };
    request.onsuccess = () => {
      const db = request.result;
      // A second tab upgrading the schema would otherwise leave this handle
      // wedged open and every later transaction would fail silently.
      db.onversionchange = () => {
        db.close();
        connection = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      fail(request.error?.message ?? 'could not open the database');
      resolve(null);
    };
    request.onblocked = () => {
      fail('another tab is holding an older version of the database open');
      resolve(null);
    };
  });
  return connection;
}

function fail(message) {
  unavailableReason = message;
  console.warn(`[storage] IndexedDB unavailable: ${message}. Work will not be saved.`);
}

/** Why storage is unavailable, or null when it is fine. For the UI to report. */
export function storageProblem() {
  return unavailableReason;
}

/**
 * @param {string} storeName
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest} work
 * @param {*} fallback Returned on any failure.
 */
async function withStore(storeName, mode, work, fallback) {
  const db = await openDatabase();
  if (!db) return fallback;
  return new Promise((resolve) => {
    let request;
    try {
      const transaction = db.transaction(storeName, mode);
      transaction.onerror = () => resolve(fallback);
      transaction.onabort = () => resolve(fallback);
      request = work(transaction.objectStore(storeName));
    } catch (error) {
      console.warn(`[storage] ${storeName} transaction failed:`, error.message);
      resolve(fallback);
      return;
    }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      // QuotaExceededError lands here. Worth a console line: it is the one
      // failure the user can actually do something about.
      console.warn(`[storage] write to ${storeName} failed:`, request.error?.name ?? 'unknown');
      resolve(fallback);
    };
  });
}

/**
 * @returns {Promise<*>} the stored value, or `fallback` when absent or unreadable.
 */
export async function idbGet(storeName, key, fallback = null) {
  const value = await withStore(storeName, 'readonly', (store) => store.get(key), undefined);
  return value === undefined ? fallback : value;
}

/** @returns {Promise<boolean>} true when the value is definitely stored. */
export async function idbSet(storeName, key, value) {
  const result = await withStore(storeName, 'readwrite', (store) => store.put(value, key), false);
  return result !== false;
}

/** @returns {Promise<boolean>} */
export async function idbDelete(storeName, key) {
  const result = await withStore(storeName, 'readwrite', (store) => store.delete(key), false);
  return result !== false;
}

/** @returns {Promise<string[]>} */
export async function idbKeys(storeName) {
  return (await withStore(storeName, 'readonly', (store) => store.getAllKeys(), [])) ?? [];
}
