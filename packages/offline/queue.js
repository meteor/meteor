import { Meteor } from 'meteor/meteor';
import { DDP } from 'meteor/ddp-client';
import { EJSON } from 'meteor/ejson';
import { Random } from 'meteor/random';
import * as db from './db.js';

// The persisted Method queue. Meteor already keeps an in-memory queue and
// re-sends unanswered calls when the connection comes back; a record here only
// has to survive a page unload, so it is written when the call is made and
// settled when the server answers, through the `onResultReceived` option that
// Meteor calls for every call whatever the caller's own promise or callback.
let allowed = new Set();
let emit = () => {};
let replaying = null; // id of the record being re-issued by replay()
let lastQueuedAt = 0;
// Record ids already handed to Meteor in this page: replay() skips them so a
// call made while Offline.start() or a user switch is still running is not
// issued a second time.
const inFlight = new Set();

export function configure(methods, onEvent) {
  allowed = new Set(methods);
  emit = onEvent;
}

// A call made from inside a stub never reaches the server on its own: Meteor
// runs it as part of the enclosing simulation.
function inSimulation() {
  const invocation = DDP._CurrentMethodInvocation.get();
  return !!(invocation && invocation.isSimulation);
}

// A re-issued call keeps its record whatever the list says now: a Method the
// app no longer lists is still answered once, then forgotten.
const recorded = (name, options) =>
  (allowed.has(name) || replaying !== null) && !(options && options.noRetry) && !inSimulation();

const recordedApply = (apply) =>
  function (name, args, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    options = options || {};
    if (!recorded(name, options)) return apply.call(this, name, args, options, callback);
    const record = track(name, args);
    try {
      return apply.call(this, name, args, recording(record, options), callback);
    } catch (error) {
      // A stub exception with throwStubExceptions: the call is not sent.
      settle(record, error);
      throw error;
    }
  };

const recordedApplyAsync = (applyAsync) =>
  function (name, args, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    options = options || {};
    if (!recorded(name, options)) return applyAsync.call(this, name, args, options, callback);
    const record = track(name, args);
    const promise = applyAsync.call(this, name, args, recording(record, options), callback);
    if (options.throwStubExceptions) {
      // serverPromise is a separate promise object: handling it here leaves
      // the caller's own rejection handling untouched.
      promise.serverPromise.then(null, (error) => settle(record, error));
    }
    return promise;
  };

// Installed when the package loads, before the app's code and the packages
// that keep a reference to these functions. Meteor.call and Meteor.callAsync
// go through the connection's apply and applyAsync; Meteor.apply and
// Meteor.applyAsync were bound to the original ones when ddp-client loaded,
// so they are wrapped on their own.
const connection = Meteor.connection;
connection.apply = recordedApply(connection.apply);
connection.applyAsync = recordedApplyAsync(connection.applyAsync);
Meteor.apply = recordedApply(Meteor.apply);
Meteor.applyAsync = recordedApplyAsync(Meteor.applyAsync);

// The options that settle the record on the server's answer, keeping the
// caller's own onResultReceived if any.
function recording(record, options = {}) {
  const safeOptions = options || {};
  const { onResultReceived } = safeOptions;
  return {
    ...safeOptions,
    onResultReceived(error, result) {
      settle(record, error);
      if (onResultReceived) onResultReceived(error, result);
    },
  };
}

function track(name, args) {
  const dbName = db.currentName();
  if (replaying) return { id: replaying, name, dbName, stored: Promise.resolve(true) };
  const id = Random.id();
  const normalizedArgs = args == null ? [] : Array.from(args);
  // Strictly increasing: calls made in the same millisecond replay in order.
  lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
  const record = { id, name, args: EJSON.stringify(normalizedArgs), queuedAt: lastQueuedAt, status: 'pending' };
  inFlight.add(id);
  const stored = db.put('calls', record, dbName).catch((error) => {
    db.warn(error);
    return false;
  });
  emit('method.queued', { id, name });
  return { id, name, dbName, stored };
}

function cloneStorable(value) {
  if (value === undefined) return undefined;
  try {
    const cloned = EJSON.clone(value);
    if (typeof structuredClone === 'function') structuredClone(cloned);
    return cloned;
  } catch {
    // Left out: the copy must stay storable in IndexedDB.
    return undefined;
  }
}

function errorToJSON(error) {
  if (!error || typeof error !== 'object') {
    return { message: String(error) };
  }
  const json = {
    error: cloneStorable(error.error),
    reason: typeof error.reason === 'string' ? error.reason : undefined,
    message: typeof error.message === 'string' ? error.message : String(error),
  };
  if (error.details !== undefined) {
    const details = cloneStorable(error.details);
    if (details !== undefined) json.details = details;
  }
  return json;
}

function settle(record, error) {
  if (record.settled) return;
  record.settled = true;
  const { id, name, dbName, stored } = record;
  inFlight.delete(id);
  stored
    .then(async (written) => {
      if (!written) return;
      const existing = await db.get('calls', id, dbName);
      if (!existing) return; // dropped by the app or user switched in the meantime
      if (!error) {
        const removed = await db.remove('calls', id, dbName);
        if (removed) emit('method.done', { id, name });
        return;
      }
      const updated = await db.put('calls', { ...existing, status: 'failed', error: errorToJSON(error) }, dbName);
      if (updated) emit('method.failed', { id, name, error });
    })
    .catch(db.warn);
}

function parseArgs(record) {
  const parsed = EJSON.parse(record.args);
  if (!Array.isArray(parsed)) throw new Error('recorded call args must be an array');
  return parsed;
}

const byQueueOrder = (a, b) => a.queuedAt - b.queuedAt;
const withArgs = (record) => {
  try {
    return { ...record, args: parseArgs(record) };
  } catch (error) {
    Meteor._debug(`[offline] unreadable args for recorded call ${record.name} (${record.id})`, error);
    return { ...record, args: [] };
  }
};

async function records(status) {
  return (await db.all('calls')).filter((record) => record.status === status).sort(byQueueOrder);
}

// Re-issues the recorded calls through Meteor, oldest first. Their stubs put
// the optimistic documents back and Meteor sends them once connected. One stub
// at a time: a call started while another stub is still running would be taken
// for a nested stub call and never reach the server.
export async function replay(connection = Meteor.connection) {
  const dbName = db.currentName();
  const pendingRecords = await records('pending');
  for (const record of pendingRecords) {
    if (typeof record.queuedAt === 'number' && record.queuedAt > lastQueuedAt) {
      lastQueuedAt = record.queuedAt;
    }
  }
  let replayed = 0;
  for (const record of pendingRecords) {
    if (inFlight.has(record.id)) continue;
    let args;
    try {
      args = parseArgs(record);
    } catch (error) {
      Meteor._debug(`[offline] dropping unreadable recorded call ${record.name} (${record.id})`, error);
      await db.remove('calls', record.id, dbName).catch(db.warn);
      continue;
    }
    inFlight.add(record.id);
    replaying = record.id;
    let promise;
    try {
      promise = connection.callAsync(record.name, ...args);
    } catch (error) {
      inFlight.delete(record.id);
      Meteor._debug(`[offline] could not replay ${record.name} (${record.id})`, error);
      continue;
    } finally {
      replaying = null;
    }
    replayed += 1;
    // The failure, if any, is recorded and reported by settle().
    promise.catch(() => {});
    await promise.stubPromise.catch(() => {});
  }
  return replayed;
}

export const pending = async () => (await records('pending')).map(withArgs);
export const failed = async () => (await records('failed')).map(withArgs);

export async function drop(id) {
  inFlight.delete(id);
  await db.remove('calls', id);
  emit('method.dropped', { id });
}
