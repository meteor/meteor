import { Meteor } from 'meteor/meteor';

// One IndexedDB database per user. `documents` holds the copy of the mirrored
// collections (one row per document, indexed by collection), `calls` the
// persisted Method queue. Every operation waits for the database being opened,
// so a call recorded right after Offline.start() is not lost.
const PREFIX = 'meteor-offline:';
let active = null; // { name, db }
let targetName = null;
let opening = Promise.resolve();

export const nameFor = (userId) => PREFIX + (userId || 'anonymous');
export const currentName = () => targetName;

export const warn = (error) => Meteor._debug('[offline] IndexedDB operation failed', error);

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function open(name) {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available'));
  }
  const req = indexedDB.open(name, 1);
  req.onupgradeneeded = () => {
    const documents = req.result.createObjectStore('documents', { keyPath: 'key' });
    documents.createIndex('collection', 'collection');
    req.result.createObjectStore('calls', { keyPath: 'id' });
  };
  return request(req).then((database) => {
    // Release the handle when another tab deletes this database (logout) or
    // when iOS Safari / WKWebView closes an idle connection after backgrounding,
    // so deletes do not block and the next operation reopens cleanly.
    const release = () => {
      if (active && active.db === database) active = null;
    };
    database.onversionchange = () => {
      database.close();
      release();
    };
    database.onclose = release;
    return database;
  });
}

function openTarget(name) {
  // Chain off a recovered promise so one failed open never poisons later ones.
  const next = opening
    .catch(() => {})
    .then(async () => {
      if (targetName !== name) return null;
      if (active && active.name === name) return null;
      const previous = active;
      const database = await open(name);
      if (targetName !== name) {
        database.close();
        return null;
      }
      active = { name, db: database };
      if (!previous) return null;
      previous.db.close();
      return previous.name;
    });
  opening = next;
  return next;
}

// Makes the user's database the active one. Resolves with the name of the
// previously active database, or null when nothing changed.
export function use(userId) {
  const name = nameFor(userId);
  if (targetName === name && active && active.name === name) return Promise.resolve(null);
  targetName = name;
  return openTarget(name);
}

export function close() {
  targetName = null;
  if (active) {
    active.db.close();
    active = null;
  }
}

export function destroy(name) {
  if (active && active.name === name) {
    active.db.close();
    active = null;
  }
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    // If another tab (e.g. a throttled background tab) still holds the database
    // open, do not hang user switching indefinitely; IndexedDB completes the
    // delete as soon as that connection closes.
    req.onblocked = () => resolve();
  });
}

async function ensureOpen(expectedName) {
  await opening;
  if (!targetName) {
    throw new Error('Offline.start() must be called first');
  }
  if (expectedName && targetName !== expectedName) return null;
  if (!active || active.name !== targetName) {
    await openTarget(targetName);
  }
  if (!active || (expectedName && active.name !== expectedName)) return null;
  return active.db;
}

// Writes resolve once the transaction is committed, so a record is on disk
// before the caller moves on. Returns false when skipped because the active
// database changed before the write ran.
async function write(storeName, run, expectedName) {
  const database = await ensureOpen(expectedName);
  if (!database) return false;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    run(transaction.objectStore(storeName));
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function read(storeName, run, expectedName, fallback) {
  const database = await ensureOpen(expectedName);
  if (!database) return fallback;
  return request(run(database.transaction(storeName).objectStore(storeName)));
}

export const put = (storeName, value, expectedName) =>
  write(storeName, (store) => store.put(value), expectedName);
export const remove = (storeName, key, expectedName) =>
  write(storeName, (store) => store.delete(key), expectedName);
export const batch = (storeName, operations, expectedName) => {
  if (operations.length === 0) return Promise.resolve(false);
  return write(
    storeName,
    (store) => {
      for (const op of operations) {
        if (op.type === 'put') store.put(op.value);
        else store.delete(op.key);
      }
    },
    expectedName,
  );
};
export const get = (storeName, key, expectedName) =>
  read(storeName, (store) => store.get(key), expectedName, undefined);
export const all = (storeName, expectedName) =>
  read(storeName, (store) => store.getAll(), expectedName, []);
export const allBy = (storeName, index, key, expectedName) =>
  read(storeName, (store) => store.index(index).getAll(key), expectedName, []);
export const clearStore = (storeName, expectedName) =>
  write(storeName, (store) => store.clear(), expectedName);
export const clearAll = () =>
  Promise.all(['documents', 'calls'].map((storeName) => write(storeName, (store) => store.clear())));
