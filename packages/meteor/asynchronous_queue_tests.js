function queueTestGate() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function yieldTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

function withQueueTestTimeout(promise, label, ms = 5000) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function withEnv(key, value, fn) {
  const previous = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  const restore = () => {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  };
  try {
    const result = fn();
    if (result && typeof result.finally === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

Tinytest.addAsync('async queue - parallel batches honor the concurrency limit', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 2;
  queue._batchSize = 128;
  const gate = queueTestGate();
  const pairStarted = queueTestGate();
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 6 }, () => queue.runTask(async () => {
    active += 1;
    peak = Math.max(peak, active);
    if (active === 2) pairStarted.resolve();
    await gate.promise;
    active -= 1;
  }));
  try {
    await pairStarted.promise;
    test.equal(active, 2);
  } finally {
    gate.resolve();
    await Promise.all(tasks);
  }
  test.equal(peak, 2);
  test.equal(queue._activePromises.size, 0);
  await queue.drain();
});

Tinytest.addAsync('async queue - rejected parallel tasks release tracking and allow later chunks', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 2;
  queue._batchSize = 128;
  const failure = new Error('expected task failure');
  const first = queue.runTask(async () => { throw failure; });
  const second = queue.runTask(async () => 'second');
  const third = queue.runTask(async () => 'third');
  const settled = await Promise.allSettled([first, second, third]);
  test.equal(settled[0].status, 'rejected');
  test.isTrue(settled[0].reason === failure);
  test.equal(settled[1].value, 'second');
  test.equal(settled[2].value, 'third');
  test.equal(queue._activePromises.size, 0);
  await queue.drain();
});

Tinytest.addAsync('async queue - drain waits for unstarted batch chunks with concurrency 1', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 1;
  queue._batchSize = 128;
  const secondGate = queueTestGate();
  let secondFinished = false;

  const first = queue.runTask(async () => 'first');
  const second = queue.runTask(async () => {
    await secondGate.promise;
    secondFinished = true;
    return 'second';
  });

  await first;

  let drainSettled = false;
  const drainPromise = queue.drain().then(() => {
    drainSettled = true;
  });

  try {
    await Promise.resolve();
    await Promise.resolve();
    await yieldTurn();
    test.isFalse(drainSettled);
    test.isFalse(secondFinished);
  } finally {
    secondGate.resolve();
    await Promise.all([second, drainPromise]);
  }

  test.isTrue(secondFinished);
  test.isTrue(drainSettled);
  test.equal(queue._activePromises.size, 0);
  await queue.drain();
});

Tinytest.addAsync('async queue - drain waits for later chunk under default concurrency', async test => {
  await withEnv('METEOR_ASYNC_QUEUE_MAX_CONCURRENT', undefined, async () => {
    const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
    queue._batchSize = 128;
    test.equal(queue._maxConcurrent, 16);

    const lastGate = queueTestGate();
    let lastFinished = false;

    const firstChunk = Array.from({ length: 16 }, (_, i) => queue.runTask(async () => i));
    const seventeenth = queue.runTask(async () => {
      await lastGate.promise;
      lastFinished = true;
      return 16;
    });

    await firstChunk[15];

    let drainSettled = false;
    const drainPromise = queue.drain().then(() => {
      drainSettled = true;
    });

    try {
      await Promise.resolve();
      await Promise.resolve();
      await yieldTurn();
      test.isFalse(drainSettled);
      test.isFalse(lastFinished);
    } finally {
      lastGate.resolve();
      await Promise.all([...firstChunk, seventeenth, drainPromise]);
    }

    test.isTrue(lastFinished);
    test.isTrue(drainSettled);
    test.equal(queue._activePromises.size, 0);
    await queue.drain();
  });
});

Tinytest.addAsync('async queue - invalid concurrency env values fall back to default', async test => {
  for (const invalidValue of ['abc', '0', '-2', '   ', '3.5', '8abc', '1e3']) {
    await withEnv('METEOR_ASYNC_QUEUE_MAX_CONCURRENT', invalidValue, async () => {
      const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
      test.equal(queue._maxConcurrent, 16);

      const results = await Promise.all([
        queue.runTask(async () => 'a'),
        queue.runTask(async () => 'b'),
      ]);
      test.equal(results, ['a', 'b']);
      await queue.drain();
      test.equal(queue._activePromises.size, 0);
    });
  }
});

Tinytest.addAsync('async queue - drain resets state after in-flight rejection', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 4;
  queue._batchSize = 128;
  const failGate = queueTestGate();
  const failure = new Error('in-flight failure');

  const failingTask = queue.runTask(async () => {
    await failGate.promise;
    throw failure;
  });
  const failingOutcome = failingTask.then(
    () => null,
    err => err
  );

  // Start drain before the batch runs so flush() shares the chunk with failingTask
  // and completes while failingTask is still active in _activePromises.
  const firstDrainOutcome = queue.drain().then(
    () => null,
    err => err
  );

  await yieldTurn();
  failGate.resolve();

  const [taskErr, drainErr] = await Promise.all([failingOutcome, firstDrainOutcome]);
  test.isTrue(taskErr === failure);
  test.isTrue(drainErr === failure);
  test.isFalse(queue._draining);

  const followUpGate = queueTestGate();
  let followUpFinished = false;
  const followUpTask = queue.runTask(async () => {
    await followUpGate.promise;
    followUpFinished = true;
    return 'recovered';
  });

  let secondDrainSettled = false;
  const secondDrain = queue.drain().then(() => {
    secondDrainSettled = true;
  });

  try {
    await yieldTurn();
    test.isFalse(secondDrainSettled);
    test.isFalse(followUpFinished);
  } finally {
    followUpGate.resolve();
    await Promise.all([followUpTask, secondDrain]);
  }

  test.isTrue(followUpFinished);
  test.isTrue(secondDrainSettled);
  test.isFalse(queue._draining);
  test.equal(queue._activePromises.size, 0);
  await queue.drain();
});

Tinytest.addAsync('async queue - handles sync throws, async rejections, and continued work', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 2;
  queue._batchSize = 128;
  const syncError = new Error('sync boom');
  const asyncError = new Error('async boom');

  const settled = await Promise.allSettled([
    queue.runTask(() => 1),
    queue.runTask(() => { throw syncError; }),
    queue.runTask(async () => { throw asyncError; }),
    queue.runTask(() => undefined),
    queue.runTask(async () => 5),
  ]);

  test.equal(settled[0].value, 1);
  test.isTrue(settled[1].reason === syncError);
  test.isTrue(settled[2].reason === asyncError);
  test.equal(settled[3].value, undefined);
  test.equal(settled[4].value, 5);
  await queue.drain();
  test.equal(queue._activePromises.size, 0);

  const originalDebug = Meteor._debug;
  const debugCalls = [];
  const detachedError = new Error('detached failure');
  Meteor._debug = (...args) => debugCalls.push(args);
  try {
    queue.queueTask(async () => { throw detachedError; });
    const afterDetached = await queue.runTask(() => 42);
    test.equal(afterDetached, 42);
    await queue.drain();
  } finally {
    Meteor._debug = originalDebug;
  }
  test.isTrue(debugCalls.some(args =>
    typeof args[0] === 'string' &&
    (args[0].includes('Exception in queued task') || args[0].includes('Exception from task')) &&
    args.includes(detachedError)
  ));
  test.equal(queue._activePromises.size, 0);
});

Tinytest.addAsync('async queue - throwing logger does not corrupt pending accounting or strand chunks', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: false });
  queue._maxConcurrent = 2;
  queue._batchSize = 128;
  const siblingStarted = queueTestGate();
  const siblingGate = queueTestGate();
  const debugAttempted = queueTestGate();
  const originalDebug = Meteor._debug;
  Meteor._debug = () => {
    debugAttempted.resolve();
    throw new Error('logger failure');
  };

  try {
    queue.queueTask(async () => { throw new Error('detached task failure'); });
    const sibling = queue.runTask(async () => {
      siblingStarted.resolve();
      await siblingGate.promise;
      return 'sibling';
    });
    const laterChunk = queue.runTask(async () => 'later-chunk');

    await withQueueTestTimeout(
      Promise.all([siblingStarted.promise, debugAttempted.promise]),
      'sibling start and logger invocation');
    await yieldTurn();
    siblingGate.resolve();

    const [siblingResult, laterChunkResult] = await withQueueTestTimeout(
      Promise.all([sibling, laterChunk]), 'sibling and later chunk');
    test.equal(siblingResult, 'sibling');
    test.equal(laterChunkResult, 'later-chunk');

    const followUp = await withQueueTestTimeout(
      queue.runTask(async () => 'follow-up'), 'follow-up task');
    test.equal(followUp, 'follow-up');
    await withQueueTestTimeout(queue.drain(), 'queue drain');
    test.equal(queue._pendingBatchTasks, 0);
    test.equal(queue._activePromises.size, 0);
  } finally {
    // Restore the logger first so a bounded failure cannot leak the throwing
    // logger, then release the gate so any started task can finish.
    Meteor._debug = originalDebug;
    siblingGate.resolve();
  }
});

Tinytest.addAsync('async queue - ordered mode preserves sequential execution after failures', async test => {
  const queue = new Meteor._AsynchronousQueue({ orderMatters: true });
  const events = [];
  const gate1 = queueTestGate();
  const orderedError = new Error('ordered failure');

  const t1 = queue.runTask(async () => {
    events.push('start-1');
    await gate1.promise;
    events.push('end-1');
    return 1;
  });
  const t2 = queue.runTask(async () => {
    events.push('start-2');
    throw orderedError;
  });
  const t3 = queue.runTask(async () => {
    events.push('start-3');
    return 3;
  });

  await yieldTurn();
  test.equal(events, ['start-1']);

  gate1.resolve();
  const settled = await Promise.allSettled([t1, t2, t3]);
  test.equal(events, ['start-1', 'end-1', 'start-2', 'start-3']);
  test.equal(settled[0].value, 1);
  test.isTrue(settled[1].reason === orderedError);
  test.equal(settled[2].value, 3);
  await queue.drain();
  test.equal(queue._activePromises.size, 0);
});
