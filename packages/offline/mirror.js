import { Meteor } from 'meteor/meteor';
import { EJSON } from 'meteor/ejson';
import * as db from './db.js';

// Documents are stored as EJSON so dates, binaries and ObjectIDs survive the
// round trip; the key is the collection name plus the EJSON form of the id.
const keyFor = (collection, id) => `${collection._name}:${EJSON.stringify(id)}`;

// Loads the copy of a collection into Minimongo, in one paused batch, skipping
// the documents already there. Unreadable entries (e.g. a removed custom EJSON
// type) are dropped so one bad row cannot brick startup.
export async function hydrate(collection) {
  const dbName = db.currentName();
  const rows = await db.allBy('documents', 'collection', collection._name, dbName);
  const local = collection._collection;
  let count = 0;
  local.pauseObservers();
  try {
    for (const row of rows) {
      let doc;
      try {
        doc = EJSON.parse(row.doc);
      } catch (error) {
        Meteor._debug(`[offline] skipping unreadable document ${row.key}`, error);
        db.remove('documents', row.key, dbName).catch(db.warn);
        continue;
      }
      if (!doc || doc._id === undefined) continue;
      if (local.findOne(doc._id, { fields: { _id: 1 } })) continue;
      local.insert(doc);
      count += 1;
    }
  } finally {
    local.resumeObserversClient();
  }
  return count;
}

// Keeps the copy in sync with Minimongo from now on. Writes are scoped to the
// database that was active when mirroring started and coalesced into one
// IndexedDB transaction per microtask so large sync batches stay atomic and
// avoid per-document transaction overhead on mobile WebViews. On boot the
// documents already there came from the copy itself, so the initial `added`
// calls are skipped; on a login they are the new user's copy and are flushed
// immediately as one batch.
export function mirror(collection, { initial = false } = {}) {
  const dbName = db.currentName();
  let pending = new Map();
  let scheduled = false;
  let stopped = false;

  const flush = () => {
    scheduled = false;
    if (stopped || pending.size === 0) {
      pending.clear();
      return;
    }
    const operations = Array.from(pending.values());
    pending = new Map();
    db.batch('documents', operations, dbName).catch(db.warn);
  };

  const enqueue = (key, op) => {
    if (stopped) return;
    pending.set(key, op);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flush);
    }
  };

  const save = (doc) => {
    const key = keyFor(collection, doc._id);
    enqueue(key, {
      type: 'put',
      value: { key, collection: collection._name, doc: EJSON.stringify(doc) },
    });
  };

  // Raw documents: a collection transform must not reach the copy.
  const handle = collection.find({}, { transform: null }).observe({
    _suppress_initial: !initial,
    added: save,
    changed: save,
    removed: (doc) => {
      const key = keyFor(collection, doc._id);
      enqueue(key, { type: 'delete', key });
    },
  });

  if (initial) flush();

  return {
    stop() {
      stopped = true;
      pending.clear();
      handle.stop();
    },
  };
}
