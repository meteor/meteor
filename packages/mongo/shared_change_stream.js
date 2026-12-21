import { Meteor } from 'meteor/meteor';
import { MongoDB } from './mongo_common';

/**
 * SharedChangeStream — one MongoDB change stream shared per collection.
 *
 * Every driver on a collection watches the whole collection with identical
 * options and filters per-document in its own matcher, so they can share one
 * server-side cursor. This opens a single collection.watch() and multicasts each
 * raw event in-process to every subscribed driver — like the oplog driver
 * sharing one tail via a crossbar.
 *
 * It owns the cursor lifecycle: an error/close restarts from the last resume
 * token (startAfter), replaying events missed while reconnecting. A resumable
 * restart replaces only the cursor; drivers are untouched. A NON-resumable error
 * (e.g. the token aged out of the oplog) instead drops the token, reopens from a
 * fresh start time, and reconciles each driver with the collection for the events
 * lost during the gap (see _restart / _resyncDrivers).
 */
// Events after which the collection no longer holds the documents its drivers
// publish: it was dropped or renamed away (alone or with its database), or the
// server is invalidating the cursor for one of those reasons.
const COLLECTION_GONE_OPERATIONS = ['drop', 'rename', 'dropDatabase', 'invalidate'];

export class SharedChangeStream {
  constructor(mongoHandle, collectionName, onEmpty) {
    this._mongoHandle = mongoHandle;
    this._collectionName = collectionName;
    // Called when the last driver detaches so the owner can deregister us.
    this._onEmpty = onEmpty;

    this._drivers = new Set();
    this._changeStream = null;
    this._stopped = false;
    // Where a restart reopens the stream (startAfter): the resume token the
    // node driver caches per the change streams spec, which advances past the
    // last event while other collections write (postBatchResumeToken).
    this._resumeToken = null;
    // Replay from the original watch position if the first pull fails before
    // the driver receives a token.
    this._startAtOperationTime = null;
    // A split event is delivered only after every fragment arrives. Keep both
    // this assembly and the last fragment's token across resumable restarts:
    // MongoDB resumes at the NEXT fragment, not at the start of the event.
    this._pendingSplitEvent = null;
    // In-flight open, so concurrent callers share one watch() instead of
    // racing a second cursor.
    this._startPromise = null;
    this._restartTimer = null;
    // Set when a restart is triggered by a non-resumable error so the reopened
    // stream reconciles its drivers with the collection (see _restart).
    this._historyLost = false;
    // A cursor opened while _historyLost is set, whose pump has not started
    // yet (see _open and _restart).
    this._heldStream = null;
    // Op time the reopened stream's resync is guaranteed to cover (set in _open
    // on a non-resumable reopen); lets drivers release fences up to it.
    this._resyncFloorOperationTime = null;
    // Serialize _restart: a second error firing on the freshly reopened cursor
    // while the previous restart is still awaiting its reconcile must not run a
    // second restart (and a second resync) concurrently. It coalesces into one
    // follow-up run via _restartRequested instead.
    this._restarting = false;
    this._restartRequested = false;
    // Consecutive failures; grows the retry delay so a persistently broken
    // stream (e.g. mid-shutdown) backs off instead of spinning ~10x/sec.
    this._restartFailures = 0;
    // Whether the CURRENT cursor's failure has already been counted. One cursor
    // can fail twice (an incomplete split event, then an error while its restart
    // is pending), so this de-dupes the count; reset in _open for each fresh
    // cursor.
    this._failureCounted = false;
    // Whether the event being dispatched leaves more events of its getMore
    // reply behind (see hasUndeliveredChanges).
    this._moreFetched = false;
  }

  get size() {
    return this._drivers.size;
  }

  // Subscribe a driver, opening the stream on the first one. Resolves once open
  // so the driver can read its snapshot knowing events are now queued for it.
  async addDriver(driver) {
    if (this._stopped) {
      throw new Error('SharedChangeStream used after stop');
    }
    this._drivers.add(driver);
    await this._ensureOpen();
  }

  // Open if needed, coalescing concurrent callers onto one in-flight open.
  // _startPromise is set synchronously before any await, so no double open.
  _ensureOpen() {
    if (this._changeStream || this._stopped) {
      return Promise.resolve();
    }
    if (!this._startPromise) {
      this._startPromise = this._open().finally(() => {
        this._startPromise = null;
      });
    }
    return this._startPromise;
  }

  // Unsubscribe a driver; tear down once the last one leaves.
  async removeDriver(driver) {
    this._drivers.delete(driver);
    if (this._drivers.size === 0) {
      await this._stop();
    }
  }

  async _open() {
    if (this._stopped) return;

    const collection = this._mongoHandle._changeStreamCollection(this._collectionName);

    // Pin the start time before opening: otherwise the stream begins whenever
    // mongo processes the $changeStream command, and writes landing in that gap
    // are dropped. Skipped on resume (the token already pins the start).
    let startAtOperationTime = this._historyLost ? null : this._startAtOperationTime;
    this._resyncFloorOperationTime = null;
    if (!this._resumeToken && !startAtOperationTime) {
      try {
        const pingRes = await this._mongoHandle.db.command({ ping: 1 });
        startAtOperationTime = pingRes?.operationTime;
      } catch (e) {
        // Best-effort; falls back to mongo's default of "now".
      }
      // Reopening after a non-resumable error: the resync (see _restart) reads
      // the collection after this ping, so it covers every event at or before
      // it. Start strictly after it — startAtOperationTime is inclusive, and the
      // failing event (e.g. an oversized one, #14763) is often the latest op, so
      // an inclusive start would hit it again until another write lands.
      if (this._historyLost && startAtOperationTime) {
        this._resyncFloorOperationTime = startAtOperationTime;
        startAtOperationTime = new MongoDB.Timestamp(startAtOperationTime.add(1));
      }
      this._startAtOperationTime = startAtOperationTime;
    }

    if (this._stopped) return;

    // Do not filter events: a server-side filter would
    // skip events, so _setLastProcessedOperationTime wouldn't advance for their
    // clusterTime while the fence still targets it — wedging _waitUntilCaughtUp.
    // Per-document filtering happens in each driver's matcher instead.
    const changeStreamOptions = {
      fullDocument: 'updateLookup',
      fullDocumentBeforeChange: 'whenAvailable',
    };
    if (this._resumeToken) {
      changeStreamOptions.startAfter = this._resumeToken;
    } else if (startAtOperationTime) {
      changeStreamOptions.startAtOperationTime = startAtOperationTime;
    }

    const changeStream = collection.watch([
      { $changeStreamSplitLargeEvent: {} },
    ], changeStreamOptions);
    this._changeStream = changeStream;
    // Fresh cursor: its failure (if any) has not been counted yet.
    this._failureCounted = false;
    this._moreFetched = false;

    // _onChange drops every event while _historyLost is set, and a dropped
    // event never advances its drivers: a fence waiting on that write would
    // park until the next one. So a cursor opened to recover from history
    // loss delivers nothing until _restart has cleared the flag and started
    // its pump (see _pumpHeldStream).
    if (this._historyLost) {
      this._heldStream = changeStream;
    } else {
      this._pump(changeStream);
    }
  }

  // Start the pump of a cursor that _open held back. A cursor that has been
  // replaced or closed since is left alone.
  _pumpHeldStream() {
    const held = this._heldStream;
    this._heldStream = null;
    if (held && held === this._changeStream && !this._stopped) {
      this._pump(held);
    }
  }

  // Pulls events with next() instead of listening for 'change'. A listener
  // also gets 'close' each time the driver replaces its cursor to resume, so
  // restarting on 'close' threw away a stream the driver had already resumed
  // and reopened it from our own, older token. next() resumes inside the
  // driver for as long as each resume succeeds and rejects only once the
  // stream is finished, which leaves _onStreamError a single failure path.
  _pump(changeStream) {
    // The driver's cached token belongs to the event just returned: read it
    // before the next pull can move it.
    const dispatch = Meteor.bindEnvironment(
      (change) => this._onChange(change, changeStream.resumeToken)
    );
    const fail = Meteor.bindEnvironment((error) => this._onStreamError(changeStream, error));
    (async () => {
      while (!this._stopped && this._changeStream === changeStream) {
        let change;
        try {
          change = await changeStream.next();
        } catch (error) {
          fail(error);
          return;
        }
        if (this._stopped || this._changeStream !== changeStream) return;
        // Set before the dispatch and left until the next pull returns, so it
        // also covers the event that is on its way from the driver's buffer.
        this._moreFetched = (changeStream.cursor?.bufferedCount?.() ?? 0) > 0;
        dispatch(change);
      }
    })();
  }

  // Whether the event dispatched last left more events of its getMore reply
  // behind in the driver, so more are about to be dispatched without another
  // round trip. The pump records it at each dispatch: it describes that event,
  // not the stream at the time of the call. MongoDB applies a multi-document
  // delete in batches whose events share a clusterTime, and nothing in an
  // event marks the last one; this is how a driver learns that the rest of
  // such a batch is on its way (see
  // ChangeStreamObserveDriver._setLastProcessedOperationTime).
  //
  // It cannot see past the reply: a batch whose events are split across two
  // replies looks complete at the cut. A reply is cut at 16MB, at the getMore
  // batch size (the node driver asks for 1000 events), and at 101 events for
  // the first reply of a cursor that was just opened or resumed. Reads the node
  // driver's internal cursor; false if that ever moves.
  hasUndeliveredChanges() {
    return this._moreFetched;
  }

  // The driver is done with this stream: a resume attempt failed, the error is
  // not resumable, or the server ended the cursor (e.g. after an invalidate).
  _onStreamError(changeStream, error) {
    // _closeStream() replaces this._changeStream before closing, so a
    // deliberate close (and a superseded stream) won't loop into a restart.
    if (this._stopped || this._changeStream !== changeStream) return;
    const closed = this._isStreamClosedError(error);
    console.error(
      closed
        ? 'ChangeStream closed unexpectedly, scheduling restart:'
        : 'ChangeStream error:',
      {
        collectionName: this._collectionName,
        driverCount: this._drivers.size,
        resumeTokenPresent: !!this._resumeToken,
        error,
      }
    );
    if (this._isNonResumableError(error)) {
      // Resuming from the token can never succeed (it aged out of the oplog,
      // or the next event is over 16MB), so reopening with it would fail on
      // every getMore again: an endless error→restart loop. Drop the token so
      // the restart falls back to startAtOperationTime (now), and flag the
      // stream so the reopened cursor reconciles its drivers: events in the
      // lost window were never delivered.
      this._resumeToken = null;
      this._pendingSplitEvent = null;
      this._historyLost = true;
    } else if (!this._historyLost) {
      // Empty batches can advance the driver's token even before its first
      // event. If the first read failed before any reply, _open can still
      // replay from the original start time.
      this._resumeToken = changeStream.resumeToken ?? this._resumeToken;
      if (!this._resumeToken && !this._startAtOperationTime) {
        // The initial ping also failed. Reconcile the observers on reopen.
        this._historyLost = true;
      }
    }
    this._noteFailure();
    const delays = Meteor?.settings?.packages?.mongo?.changeStream?.delay;
    this._scheduleRestart(this._restartDelay(
      (closed ? delays?.close : delays?.error) || 100
    ));
  }

  // What next() rejects with when the server ended the cursor (the collection
  // was dropped or renamed) rather than failing a command. A close we asked
  // for never gets this far: _onStreamError ignores a superseded stream.
  _isStreamClosedError(error) {
    return (
      error?.message === 'ChangeStream is closed' ||
      error?.name === 'MongoCursorExhaustedError'
    );
  }

  // resumeToken is where a restart resumes once this event is handled: the
  // driver's cached token (see _pump), which for the last event of a batch can
  // already be past the event's own _id.
  _onChange(change, resumeToken) {
    // Once a cursor needs resync, none of its remaining events can release a
    // fence or repopulate the discarded token while the restart is scheduled.
    // _restart clears _historyLost only after opening the replacement cursor,
    // with every driver's fence hold already in place.
    if (this._stopped || this._historyLost) return;

    if (COLLECTION_GONE_OPERATIONS.includes(change?.operationType)) {
      this._recoverFromCollectionGone(change.operationType);
      return;
    }

    // A stream that caches no token (one substituted for the driver's) hands
    // over null. The event's own _id is then the position to resume from, for
    // a fragment of a split event as much as for a whole one.
    resumeToken = resumeToken ?? change?._id;

    if (change?.splitEvent) {
      const { fragment, of } = change.splitEvent;
      const pending = this._pendingSplitEvent;
      if (!change._id || !Number.isInteger(fragment) || !Number.isInteger(of) ||
          fragment < 1 || fragment > of ||
          (pending ? fragment !== pending.fragment + 1 || of !== pending.of : fragment !== 1)) {
        this._recoverFromIncompleteEvent();
        return;
      }

      const { splitEvent, ...fields } = change;
      if (pending) {
        Object.assign(pending.change, fields);
        pending.fragment = fragment;
      } else {
        this._pendingSplitEvent = { change: fields, fragment, of };
      }
      this._resumeToken = resumeToken;
      if (fragment < of) return;
      change = this._pendingSplitEvent.change;
      this._pendingSplitEvent = null;
    } else if (this._pendingSplitEvent) {
      // An interrupted sequence cannot be published or silently skipped. The
      // same resync used for history loss recovers the collection's state.
      this._recoverFromIncompleteEvent();
      return;
    }

    // A delivered event means the reopened stream is healthy again; clear the
    // consecutive-failure count that drives restart backoff (see _restartDelay).
    this._restartFailures = 0;

    // Remember the resume token so a restart picks up here (see _open).
    if (resumeToken) {
      this._resumeToken = resumeToken;
    }

    // Multicast to every driver; each runs its own matcher/projection, advances
    // its lastProcessedOperationTime, and flushes pending writes.
    for (const driver of this._drivers) {
      if (driver._stopped) continue;
      try {
        driver._onChange(change);
      } catch (error) {
        console.error('[ChangeStreams] Error dispatching change to driver:', {
          driverId: driver._id,
          collectionName: this._collectionName,
          error,
        });
      }
    }
  }

  _recoverFromIncompleteEvent() {
    console.error('ChangeStream received an incomplete split event:', {
      collectionName: this._collectionName,
    });
    this._pendingSplitEvent = null;
    this._resumeToken = null;
    this._historyLost = true;
    this._noteFailure();
    this._scheduleRestart(this._restartDelay(100));
  }

  // The collection's documents went away without a delete event for any of
  // them, so every driver still publishes them. Reconcile the drivers with
  // what is there now through the history-lost resync, as the oplog driver
  // re-polls on a drop. The server ends the cursor after these events and
  // next() rejects (see _onStreamError); scheduling the restart here does not
  // depend on that.
  _recoverFromCollectionGone(operationType) {
    console.error('ChangeStream collection dropped or renamed, resyncing its observers:', {
      collectionName: this._collectionName,
      operationType,
    });
    this._pendingSplitEvent = null;
    this._resumeToken = null;
    this._historyLost = true;
    this._noteFailure();
    this._scheduleRestart(this._restartDelay(
      Meteor?.settings?.packages?.mongo?.changeStream?.delay?.close || 100
    ));
  }

  // Non-resumable == resuming from the stored token can never succeed, so we must
  // restart from a fresh start time:
  //   - ChangeStreamHistoryLost (286): the token aged out of the oplog.
  //   - ChangeStreamFatalError (280): the server declared the stream unusable.
  //   - BSONObjectTooLarge (10334): a field cannot be split small enough by
  //     $changeStreamSplitLargeEvent. Retain recovery for this residual case;
  //     retrying the same token would still fail forever.
  // Everything else is treated as RESUMABLE and keeps the token. This matters:
  // the mongo driver resumes resumable errors internally and next() rejects only
  // after a resume attempt fails, with the ORIGINAL error —
  // for a connectivity outage that is a MongoNetworkError (or CursorNotFound),
  // which the driver classifies as resumable by type, NOT by any error label. So
  // we must not treat "no ResumableChangeStreamError label" as non-resumable, or
  // a transient network blip would needlessly discard a still-valid token and
  // force a full-collection resync. When in doubt, resume via startAfter.
  _isNonResumableError(error) {
    if (!error) return false;
    return (
      error.code === 286 || error.codeName === 'ChangeStreamHistoryLost' ||
      error.code === 280 || error.codeName === 'ChangeStreamFatalError' ||
      error.code === 10334 || error.codeName === 'BSONObjectTooLarge'
    );
  }

  _scheduleRestart(delayMs) {
    if (this._stopped || this._restartTimer) return;
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (!this._stopped) {
        this._restart();
      }
    }, delayMs);
  }

  // Count a failure of the current cursor at most once, even if it fails twice
  // (see _failureCounted). Reset per cursor in
  // _open. (A failed REOPEN is counted directly in _restart's catch — no cursor
  // was created there, so this flag doesn't apply.)
  _noteFailure() {
    if (!this._failureCounted) {
      this._failureCounted = true;
      this._restartFailures += 1;
    }
  }

  // Exponential backoff for consecutive errors/failed reopens so a stream that
  // cannot recover (topology teardown, or a condition that re-errors on every
  // reopen) backs off instead of spinning ~10x/sec. _restartFailures is reset in
  // _onChange once the reopened stream successfully delivers an event.
  _restartDelay(baseMs) {
    return Math.min(baseMs * 2 ** Math.max(0, this._restartFailures - 1), 5000);
  }

  async _restart() {
    if (this._stopped) return;
    // Only one restart runs at a time. A second non-resumable error can fire on
    // the freshly reopened cursor while we are still awaiting _resyncDrivers();
    // running _restart again concurrently would race two resyncs on the same
    // drivers. Coalesce it into a single follow-up run (see the finally below).
    if (this._restarting) {
      this._restartRequested = true;
      return;
    }
    this._restarting = true;
    console.error('ChangeStream restart begin:', {
      collectionName: this._collectionName,
      driverCount: this._drivers.size,
      resumeTokenPresent: !!this._resumeToken,
    });
    try {
      // The reopened cursor goes live before each driver's resync runs, so hold
      // fence releases until that driver is reconciled (see _endResyncHold).
      if (this._historyLost) {
        for (const driver of this._drivers) driver._resyncPending = true;
      }
      await this._closeStream();
      if (this._stopped) return;
      // Reopen via the shared guard so a mid-restart subscriber awaits it too.
      await this._ensureOpen();
      // The reopened cursor starts at "now", so bring each driver's result set
      // back in sync with the collection for the events it never received. Only
      // clear the flag once the reopen succeeds, so a failed reopen that
      // reschedules still reconciles on the retry.
      if (this._historyLost && !this._stopped) {
        this._historyLost = false;
        // The replacement cursor has delivered nothing so far (see _open).
        // Its events are no longer dropped and every driver's fence hold is
        // in place, so it can start; the resync below copes with live events.
        this._pumpHeldStream();
        await this._resyncDrivers(this._resyncFloorOperationTime);
      }
      // Note: _restartFailures is NOT reset here. A successful reopen does not
      // mean the stream is healthy — it may error again immediately. Only an
      // actually-delivered event (in _onChange) clears the backoff counter.
      console.error('ChangeStream restart done:', {
        collectionName: this._collectionName,
        driverCount: this._drivers.size,
      });
    } catch (error) {
      console.error('Failed to restart ChangeStream:', {
        collectionName: this._collectionName,
        error,
      });
      // Retry so one failed reopen doesn't wedge the stream for all drivers, but
      // back off on repeated failures so a stream that cannot reopen (e.g. during
      // topology teardown) doesn't spin.
      this._restartFailures += 1;
      this._scheduleRestart(this._restartDelay(
        Meteor?.settings?.packages?.mongo?.changeStream?.delay?.error || 100
      ));
    } finally {
      this._restarting = false;
      // A restart requested mid-flight (e.g. a second history-lost error) still
      // needs to run now that this one has settled.
      if (this._restartRequested && !this._stopped) {
        this._restartRequested = false;
        this._scheduleRestart(0);
      }
    }
  }

  // Reconcile every attached driver with the collection after a non-resumable
  // gap. Best-effort and isolated per driver: a failed reconcile is logged, not
  // rethrown, so it can never wedge or re-loop the stream that just recovered.
  // caughtUpTo (optional) is an op time the resync is known to cover.
  async _resyncDrivers(caughtUpTo) {
    for (const driver of [...this._drivers]) {
      if (this._stopped) return;
      if (driver._stopped) continue;
      try {
        await driver._resyncAfterHistoryLost(caughtUpTo);
      } catch (error) {
        console.error('ChangeStream resync after history loss failed:', {
          collectionName: this._collectionName,
          driverId: driver._id,
          error,
        });
      } finally {
        // A resync that threw before reaching its own cleanup would otherwise
        // keep holding fence releases, hanging every later write on this
        // collection.
        if (driver._resyncPending) driver._endResyncHold();
      }
    }
  }

  async _closeStream() {
    const stream = this._changeStream;
    this._changeStream = null;
    this._heldStream = null;
    this._moreFetched = false;
    if (stream) {
      try {
        await stream.close();
      } catch (error) {
        // Ignore errors when closing.
      }
    }
  }

  async _stop() {
    if (this._stopped) return;
    this._stopped = true;
    this._pendingSplitEvent = null;
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    // Deregister before awaiting close, else an observe arriving during the
    // await would acquire this stopped stream (addDriver throws) not a fresh one.
    if (typeof this._onEmpty === 'function') {
      try {
        this._onEmpty();
      } catch (e) {
        // Ignore registry-cleanup errors.
      }
    }
    await this._closeStream();
  }
}
