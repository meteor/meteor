const DEFAULT_BATCH_SIZE = 128;
const DEFAULT_MAX_CONCURRENT = 16;

function parsePositiveInt(value, fallback) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  }
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

class AsynchronousQueue {
  /**
   * Creates a queue that processes tasks in parallel batches while preserving completion order
   * when needed. Configurable batch size and concurrency limits help optimize throughput.
   * 
   * Batch size and concurrency are configured via environment variables:
   * - METEOR_ASYNC_QUEUE_BATCH_SIZE: Number of tasks to process in each batch (default: 128)
   * - METEOR_ASYNC_QUEUE_MAX_CONCURRENT: Maximum number of concurrent tasks (default: 16)
   * 
   * @param {Object} options
   * @param {boolean} [options.orderMatters=true] Whether task completion order should be preserved
   */
  constructor({ orderMatters = true } = {}) {
    this._batchSize = parsePositiveInt(
      process.env.METEOR_ASYNC_QUEUE_BATCH_SIZE,
      DEFAULT_BATCH_SIZE
    );
    
    this._maxConcurrent = parsePositiveInt(
      process.env.METEOR_ASYNC_QUEUE_MAX_CONCURRENT,
      DEFAULT_MAX_CONCURRENT
    );
    
    this._orderMatters = orderMatters;

    this._taskHandles = new Meteor._DoubleEndedQueue();
    this._runningOrRunScheduled = false;
    this._draining = false;
    this._activePromises = new Set();
    this._pendingBatchTasks = 0;
  }

  queueTask(task) {
    const wrappedTask = Meteor.bindEnvironment(task, function (e) {
      Meteor._debug('Exception from task', e);
      throw e;
    });

    this._taskHandles.push({
      task: wrappedTask,
      name: task.name
    });

    this._scheduleRun();
  }

  async _scheduleRun() {
    if (this._runningOrRunScheduled) return;
    this._runningOrRunScheduled = true;

    const runImmediateHandle = (fn) => {
      if (Meteor.isServer) {
        Meteor._runFresh(() => setImmediate(fn));
        return;
      }
      setTimeout(fn, 0);
    };

    return new Promise(resolve => {
      runImmediateHandle(() => {
        this._run().finally(resolve);
      });
    });
  }

  async _run() {
    if (!this._runningOrRunScheduled) {
      throw new Error("expected to be _runningOrRunScheduled");
    }

    if (this._taskHandles.isEmpty()) {
      this._runningOrRunScheduled = false;
      return;
    }

    // Collect tasks for the current batch
    const batchSize = parsePositiveInt(this._batchSize, DEFAULT_BATCH_SIZE);
    const batch = [];
    while (batch.length < batchSize && !this._taskHandles.isEmpty()) {
      batch.push(this._taskHandles.shift());
    }

    // Process batch
    if (this._orderMatters) {
      await this._processOrderedBatch(batch);
    } else {
      await this._processParallelBatch(batch);
    }

    // Schedule next batch if there are more tasks
    this._runningOrRunScheduled = false;
    if (!this._taskHandles.isEmpty()) {
      this._scheduleRun();
    }
  }

  async _processParallelBatch(batch) {
    const maxConcurrent = parsePositiveInt(
      this._maxConcurrent,
      DEFAULT_MAX_CONCURRENT
    );
    this._pendingBatchTasks += batch.length;
    let unstarted = batch.length;

    const runTask = async taskHandle => {
      unstarted -= 1;
      let promise;
      let tracked = false;
      try {
        promise = taskHandle.task();
        this._activePromises.add(promise);
        tracked = true;
        const result = await promise;

        if (taskHandle.resolver) {
          taskHandle.resolver(result);
        }
      } catch (err) {
        if (taskHandle.resolver) {
          taskHandle.resolver(null, err);
        } else {
          try {
            Meteor._debug("Exception in queued task", err);
          } catch {
            // A failing logger must not reject runTask or strand remaining chunks.
          }
        }
      } finally {
        if (tracked) this._activePromises.delete(promise);
        this._pendingBatchTasks -= 1;
      }
    };

    // Start only the current chunk; constructing all task promises first
    // would run every task before the concurrency limit can take effect.
    try {
      for (let i = 0; i < batch.length; i += maxConcurrent) {
        const chunk = batch.slice(i, i + maxConcurrent).map(runTask);
        await Promise.all(chunk);
      }
    } finally {
      if (unstarted > 0) {
        this._pendingBatchTasks -= unstarted;
      }
    }
  }

  async _processOrderedBatch(batch) {
    for (const taskHandle of batch) {
      try {
        const result = await taskHandle.task();
        if (taskHandle.resolver) {
          taskHandle.resolver(result);
        }
      } catch (err) {
        if (taskHandle.resolver) {
          taskHandle.resolver(null, err);
        } else {
          Meteor._debug("Exception in queued task", err);
        }
      }
    }
  }

  async runTask(task) {
    return new Promise((resolve, reject) => {
      const resolver = (res, err) => err ? reject(err) : resolve(res);
      this._taskHandles.push({ task, name: task.name, resolver });
      this._scheduleRun();
    });
  }

  flush() {
    return this.runTask(() => {});
  }

  async drain() {
    if (this._draining) return;
    this._draining = true;

    try {
      while (
        !this._taskHandles.isEmpty() ||
        this._activePromises.size > 0 ||
        this._pendingBatchTasks > 0
      ) {
        await this.flush();
        if (this._activePromises.size > 0) {
          await Promise.all(Array.from(this._activePromises));
        }
      }
    } finally {
      this._draining = false;
    }
  }
}

Meteor._AsynchronousQueue = AsynchronousQueue;

/**
 * Backwards compatibility
 */
Meteor._SynchronousQueue = AsynchronousQueue;