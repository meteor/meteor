import has from 'lodash.has';
import identity from 'lodash.identity'
import FakeTimers from '@sinonjs/fake-timers';
import { DDP } from '../common/namespace.js';
import { Connection } from '../common/livedata_connection.js';

const newConnection = function (stream, options) {
  // Some of these tests leave outstanding methods with no result yet
  // returned. This should not block us from re-running tests when sources
  // change.
  return new Connection(
    stream,
    Object.assign(
      {
        reloadWithOutstanding: true,
        bufferedWritesInterval: 0
      },
      options
    )
  );
};

const makeConnectMessage = function (session, receivedCount) {
  const msg = {
    msg: 'connect',
    version: DDPCommon.SUPPORTED_DDP_VERSIONS[0],
    support: DDPCommon.SUPPORTED_DDP_VERSIONS,
  };

  if (session) msg.session = session;
  if (receivedCount) msg.receivedCount = receivedCount;

  return msg;
};

// Tests that stream got a message that matches expected.
// Expected is normally an object, and allows a wildcard value of '*',
// which will then match any value.
// Returns the message (parsed as a JSON object if expected is an object);
// which is particularly handy if you want to extract a value that was
// matched as a wildcard.
const testGotMessage = function (test, stream, expected) {
  if (stream.sent.length === 0) {
    test.fail({ error: 'no message received', expected: expected });
    return undefined;
  }

  let got = stream.sent.shift();

  if (typeof got === 'string' && typeof expected === 'object')
    got = JSON.parse(got);

  // An expected value of '*' matches any value, and the matching value (or
  // array of matching values, if there are multiple) is returned from this
  // function.
  if (typeof expected === 'object') {
    const keysWithStarValues = [];
    Object.entries(expected).forEach(function ([k, v]) {
      if (v === '*') keysWithStarValues.push(k);
    });
    keysWithStarValues.forEach(function (k) {
      expected[k] = got[k];
    });
  }

  test.equal(got, expected);
  return got;
};

const startAndConnect = async function (test, stream) {
  await stream.reset(); // initial connection start.

  testGotMessage(test, stream, makeConnectMessage());
  test.length(stream.sent, 0);

  await stream.receive({ msg: 'connected', session: SESSION_ID });
  test.length(stream.sent, 0);
};

const SESSION_ID = '17';

Tinytest.addAsync('livedata stub - receive data', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // data comes in for unknown collection.
  const coll_name = Random.id();
  await stream.receive({
    msg: 'added',
    collection: coll_name,
    id: '1234',
    fields: { a: 1 }
  });
  // break throught the black box and test internal state
  test.length(conn._updatesForUnknownStores[coll_name], 1);

  // XXX: Test that the old signature of passing manager directly instead of in
  // options works.
  const coll = new Mongo.Collection(coll_name, conn);

  await coll._settingUpReplicationPromise;

  // queue has been emptied and doc is in db.
  test.isUndefined(conn._updatesForUnknownStores[coll_name]);
  test.equal(coll.find({}).fetch(), [{ _id: '1234', a: 1 }]);

  // second message. applied directly to the db.
  await stream.receive({
    msg: 'changed',
    collection: coll_name,
    id: '1234',
    fields: { a: 2 }
  });
  test.equal(coll.find({}).fetch(), [{ _id: '1234', a: 2 }]);
  test.isUndefined(conn._updatesForUnknownStores[coll_name]);
});

Tinytest.addAsync('livedata stub - buffering data', async function (test) {
  // Install special setTimeout that allows tick-by-tick control in tests using sinonjs 'lolex'
  // This needs to be before the connection is instantiated.
  const clock = FakeTimers.install();
  const tick = timeout => clock.tick(timeout);

  const stream = new StubStream();
  const conn = newConnection(stream, {
    bufferedWritesInterval: 10,
    bufferedWritesMaxAge: 40
  });

  await startAndConnect(test, stream);

  const coll_name = Random.id();
  const coll = new Mongo.Collection(coll_name, conn);

  const testDocCount = async count => test.equal(await coll.find({}).count(), count);

  const testIsLiveDataWritesPromiseUndefined = isUndefined => {
    if (Meteor.isClient) {
      return;
    }
    return isUndefined
      ? test.isUndefined(conn._liveDataWritesPromise)
      : test.isNotUndefined(conn._liveDataWritesPromise);
  };

  const addDoc = async () => {
    await stream.receive({
      msg: 'added',
      collection: coll_name,
      id: Random.id(),
      fields: {}
    });
  };

  // Starting at 0 ticks.  At this point we haven't advanced the fake clock at all.

  await addDoc(); // 1st Doc
  testIsLiveDataWritesPromiseUndefined(true); // make sure _liveDataWritesPromise is not set
  await testDocCount(0); // No doc been recognized yet because it's buffered, waiting for more.
  tick(6); // 6 total ticks
  testIsLiveDataWritesPromiseUndefined(true);// make sure _liveDataWritesPromise is not set
  await testDocCount(0); // Ensure that the doc still hasn't shown up, despite the clock moving forward.
  tick(4); // 10 total ticks, 1st buffer interval
  testIsLiveDataWritesPromiseUndefined(false); // make sure _liveDataWritesPromise is set
  await conn._liveDataWritesPromise; // wait for _liveDataWritesPromise to finish
  await testDocCount(1); // No other docs have arrived, so we 'see' the 1st doc.

  await addDoc(); // 2nd doc
  testIsLiveDataWritesPromiseUndefined(true);
  tick(1); // 11 total ticks (1 since last flush)
  testIsLiveDataWritesPromiseUndefined(true);
  await testDocCount(1); // Again, second doc hasn't arrived because we're waiting for more...
  tick(9); // 20 total ticks (10 ticks since last flush & the 2nd 10-tick interval)
  testIsLiveDataWritesPromiseUndefined(false);
  await conn._liveDataWritesPromise;
  await testDocCount(2); // Now we're here and got the second document.

  // Add several docs, frequently enough that we buffer multiple times before the next flush.
  await addDoc(); // 3 docs
  tick(6); // 26 ticks (6 since last flush)
  await addDoc(); // 4 docs
  tick(6); // 32 ticks (12 since last flush)
  await addDoc(); // 5 docs
  tick(6); // 38 ticks (18 since last flush)
  await addDoc(); // 6 docs
  tick(6); // 44 ticks (24 since last flush)
  await addDoc(); // 7 docs
  tick(9); // 53 ticks (33 since last flush)
  await addDoc(); // 8 docs
  tick(9); // 62 ticks! (42 ticks since last flush, over max-age - next interval triggers flush)
  testIsLiveDataWritesPromiseUndefined(true);
  await testDocCount(2); // Still at 2 from before! (Just making sure)
  tick(1); // Ok, 63 ticks (10 since last doc, so this should cause the flush of all the docs)
  testIsLiveDataWritesPromiseUndefined(false);
  await conn._liveDataWritesPromise;
  await testDocCount(8); // See all the docs.

  // Put things back how they were.
  clock.uninstall();
});

Tinytest.addAsync('livedata stub - subscribe', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // subscribe
  let callback_fired = false;
  const sub = conn.subscribe('my_data', function () {
    callback_fired = true;
  });
  test.isFalse(callback_fired);

  test.length(stream.sent, 1);
  let message = JSON.parse(stream.sent.shift());
  const id = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'my_data', params: [] });

  let reactivelyReady = false;
  const autorunHandle = Tracker.autorun(function () {
    reactivelyReady = sub.ready();
  });
  test.isFalse(reactivelyReady);

  // get the sub satisfied. callback fires.
  await stream.receive({ msg: 'ready', subs: [id] });
  test.isTrue(callback_fired);
  Tracker.flush();
  test.isTrue(reactivelyReady);

  // Unsubscribe.
  sub.stop();
  test.length(stream.sent, 1);
  message = JSON.parse(stream.sent.shift());
  test.equal(message, { msg: 'unsub', id: id });
  Tracker.flush();
  test.isFalse(reactivelyReady);

  // Resubscribe.
  conn.subscribe('my_data');
  test.length(stream.sent, 1);
  message = JSON.parse(stream.sent.shift());
  const id2 = message.id;
  test.notEqual(id, id2);
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'my_data', params: [] });
});

Tinytest.addAsync('livedata stub - reactive subscribe', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  const rFoo = new ReactiveVar('foo1');
  const rBar = new ReactiveVar('bar1');

  const onReadyCount = {};
  const onReady = function (tag) {
    return function () {
      if (has(onReadyCount, tag)) ++onReadyCount[tag];
      else onReadyCount[tag] = 1;
    };
  };

  // Subscribe to some subs.
  let stopperHandle, completerHandle;
  const autorunHandle = Tracker.autorun(function () {
    conn.subscribe('foo', rFoo.get(), onReady(rFoo.get()));
    conn.subscribe('bar', rBar.get(), onReady(rBar.get()));
    completerHandle = conn.subscribe('completer', onReady('completer'));
    stopperHandle = conn.subscribe('stopper', onReady('stopper'));
  });

  let completerReady;
  const readyAutorunHandle = Tracker.autorun(function () {
    completerReady = completerHandle.ready();
  });

  // Check sub messages. (Assume they are sent in the order executed.)
  test.length(stream.sent, 4);
  let message = JSON.parse(stream.sent.shift());
  const idFoo1 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo', params: ['foo1'] });

  message = JSON.parse(stream.sent.shift());
  const idBar1 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'bar', params: ['bar1'] });

  message = JSON.parse(stream.sent.shift());
  const idCompleter = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'completer', params: [] });

  message = JSON.parse(stream.sent.shift());
  const idStopper = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'stopper', params: [] });

  // Haven't hit onReady yet.
  test.equal(onReadyCount, {});
  Tracker.flush();
  test.isFalse(completerReady);

  // "completer" gets ready now. its callback should fire.
  await stream.receive({ msg: 'ready', subs: [idCompleter] });
  test.equal(onReadyCount, { completer: 1 });
  test.length(stream.sent, 0);
  Tracker.flush();
  test.isTrue(completerReady);

  // Stop 'stopper'.
  stopperHandle.stop();
  test.length(stream.sent, 1);
  message = JSON.parse(stream.sent.shift());
  test.equal(message, { msg: 'unsub', id: idStopper });

  test.equal(onReadyCount, { completer: 1 });
  Tracker.flush();
  test.isTrue(completerReady);

  // Change the foo subscription and flush. We should sub to the new foo
  // subscription, re-sub to the stopper subscription, and then unsub from the old
  // foo subscription. The bar subscription should be unaffected. The completer
  // subscription should call its new onReady callback, because we always
  // call onReady for a given reactively-saved subscription.
  // The completerHandle should have been reestablished to the ready handle.
  rFoo.set('foo2');
  Tracker.flush();
  test.length(stream.sent, 3);

  message = JSON.parse(stream.sent.shift());
  const idFoo2 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo', params: ['foo2'] });

  message = JSON.parse(stream.sent.shift());
  const idStopperAgain = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'stopper', params: [] });

  message = JSON.parse(stream.sent.shift());
  test.equal(message, { msg: 'unsub', id: idFoo1 });

  test.equal(onReadyCount, { completer: 2 });
  test.isTrue(completerReady);

  // Ready the stopper and bar subs. Completing stopper should call only the
  // onReady from the new subscription because they were separate subscriptions
  // started at different times and the first one was explicitly torn down by
  // the client; completing bar should call the onReady from the new
  // subscription because we always call onReady for a given reactively-saved
  // subscription.
  await stream.receive({ msg: 'ready', subs: [idStopperAgain, idBar1] });
  test.equal(onReadyCount, { completer: 2, bar1: 1, stopper: 1 });

  // Shut down the autorun. This should unsub us from all current subs at flush
  // time.
  autorunHandle.stop();
  Tracker.flush();
  test.isFalse(completerReady);
  readyAutorunHandle.stop();

  test.length(stream.sent, 4);
  // The order of unsubs here is not important.
  const unsubMessages = stream.sent.map(JSON.parse);
  stream.sent.length = 0;
  test.equal(
    [...new Set(unsubMessages.map(msg => {
      return msg['msg']
    }))], ['unsub']);
  const actualIds = unsubMessages.map(function (msg) {
    return msg['id']
  });
  const expectedIds = [idFoo2, idBar1, idCompleter, idStopperAgain];
  actualIds.sort();
  expectedIds.sort();
  test.equal(actualIds, expectedIds);
});

Tinytest.addAsync('livedata stub - reactive subscribe handle correct', async function (
  test
) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  const rFoo = new ReactiveVar('foo1');

  // Subscribe to some subs.
  let fooHandle, fooReady;
  const autorunHandle = Tracker.autorun(function () {
    fooHandle = conn.subscribe('foo', rFoo.get());
    Tracker.autorun(function () {
      fooReady = fooHandle.ready();
    });
  });

  let message = JSON.parse(stream.sent.shift());
  const idFoo1 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo', params: ['foo1'] });

  // Not ready yet
  Tracker.flush();
  test.isFalse(fooHandle.ready());
  test.isFalse(fooReady);

  // change the argument to foo. This will make a new handle, which isn't ready
  // the ready autorun should invalidate, reading the new false value, and
  // setting up a new dep which goes true soon
  rFoo.set('foo2');
  Tracker.flush();
  test.length(stream.sent, 2);

  message = JSON.parse(stream.sent.shift());
  const idFoo2 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo', params: ['foo2'] });

  message = JSON.parse(stream.sent.shift());
  test.equal(message, { msg: 'unsub', id: idFoo1 });

  Tracker.flush();
  test.isFalse(fooHandle.ready());
  test.isFalse(fooReady);

  // "foo" gets ready now. The handle should be ready and the autorun rerun
  await stream.receive({ msg: 'ready', subs: [idFoo2] });
  test.length(stream.sent, 0);
  Tracker.flush();
  test.isTrue(fooHandle.ready());
  test.isTrue(fooReady);

  // change the argument to foo. This will make a new handle, which isn't ready
  // the ready autorun should invalidate, making fooReady false too
  rFoo.set('foo3');
  Tracker.flush();
  test.length(stream.sent, 2);

  message = JSON.parse(stream.sent.shift());
  const idFoo3 = message.id;
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo', params: ['foo3'] });

  message = JSON.parse(stream.sent.shift());
  test.equal(message, { msg: 'unsub', id: idFoo2 });

  Tracker.flush();
  test.isFalse(fooHandle.ready());
  test.isFalse(fooReady);

  // "foo" gets ready again
  await stream.receive({ msg: 'ready', subs: [idFoo3] });
  test.length(stream.sent, 0);
  Tracker.flush();
  test.isTrue(fooHandle.ready());
  test.isTrue(fooReady);

  autorunHandle.stop();
});

Tinytest.addAsync('livedata stub - this', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);
  conn.methods({
    test_this: function () {
      test.isTrue(this.isSimulation);
      this.unblock(); // should be a no-op
    }
  });

  // should throw no exceptions
  conn.call('test_this', identity);
  // satisfy method, quiesce connection
  let message = JSON.parse(stream.sent.shift());
  test.isUndefined(message.randomSeed);
  test.equal(message, {
    msg: 'method',
    method: 'test_this',
    params: [],
    id: message.id
  });
  test.length(stream.sent, 0);

  await stream.receive({ msg: 'result', id: message.id, result: null });
  await stream.receive({ msg: 'updated', methods: [message.id] });
});

if (Meteor.isClient) {
  Tinytest.addAsync('livedata stub - methods', async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    const collName = Random.id();
    const coll = new Mongo.Collection(collName, { connection: conn });

    // setup method
    conn.methods({
      do_something: async function (x) {
        return coll.insertAsync({ value: x }).stubPromise;
      }
    });

    // setup observers
    const counts = { added: 0, removed: 0, changed: 0, moved: 0 };
    const handle = await coll.find({}).observe({
      addedAt: function () {
        counts.added += 1;
      },
      removedAt: function () {
        counts.removed += 1;
      },
      changedAt: function () {
        counts.changed += 1;
      },
      movedTo: function () {
        counts.moved += 1;
      }
    });

    // call method with results callback
    let callback1Fired = false;

    // we use the applyAsync() instead of callAsync() because we want to control when to "pause"
    // or "continue" the method execution by using the methods stream.receive()
    await conn.applyAsync('do_something', ['friday!'], {}, function (err, res) {
      test.isUndefined(err);
      test.equal(res, '1234');
      callback1Fired = true;
    });
    test.isFalse(callback1Fired);

    // observers saw the method run.
    test.equal(counts, { added: 1, removed: 0, changed: 0, moved: 0 });

    // get response from server
    const message = testGotMessage(test, stream, {
      msg: 'method',
      method: 'do_something',
      params: ['friday!'],
      id: '*',
      randomSeed: '*'
    });

    test.equal(await coll.find({}).count(), 1);
    test.equal(await coll.find({ value: 'friday!' }).count(), 1);
    const docId = (await coll.findOneAsync({ value: 'friday!' }))._id;

    // results does not yet result in callback, because data is not
    // ready.
    await stream.receive({ msg: 'result', id: message.id, result: '1234' });
    test.isFalse(callback1Fired);

    // result message doesn't affect data
    test.equal(await coll.find({}).count(), 1);
    test.equal(await coll.find({ value: 'friday!' }).count(), 1);
    test.equal(counts, { added: 1, removed: 0, changed: 0, moved: 0 });

    // data methods do not show up (not quiescent yet)
    await stream.receive({
      msg: 'added',
      collection: collName,
      id: MongoID.idStringify(docId),
      fields: { value: 'tuesday' }
    });
    test.equal(await coll.find({}).count(), 1);
    test.equal(await coll.find({ value: 'friday!' }).count(), 1);
    test.equal(counts, { added: 1, removed: 0, changed: 0, moved: 0 });

    // send another methods (unknown on client)
    let callback2Fired = false;
    conn.call('do_something_else', 'monday', function (err, res) {
      callback2Fired = true;
    });
    test.isFalse(callback1Fired);
    test.isFalse(callback2Fired);

    // test we still send a method request to server
    const message2 = JSON.parse(stream.sent.shift());
    test.isUndefined(message2.randomSeed);
    test.equal(message2, {
      msg: 'method',
      method: 'do_something_else',
      params: ['monday'],
      id: message2.id
    });

    // get the first data satisfied message. changes are applied to database even
    // though another method is outstanding, because the other method didn't have
    // a stub. and its callback is called.
    await stream.receive({ msg: 'updated', methods: [message.id] });
    test.isTrue(callback1Fired);
    test.isFalse(callback2Fired);

    test.equal(await coll.find({}).count(), 1);
    test.equal(await coll.find({ value: 'tuesday' }).count(), 1);
    test.equal(counts, { added: 1, removed: 0, changed: 1, moved: 0 });

    // second result
    await stream.receive({ msg: 'result', id: message2.id, result: 'bupkis' });
    test.isFalse(callback2Fired);

    // get second satisfied; no new changes are applied.
    await stream.receive({ msg: 'updated', methods: [message2.id] });
    test.isTrue(callback2Fired);

    test.equal(await coll.find({}).count(), 1);
    test.equal(await coll.find({ value: 'tuesday', _id: docId }).count(), 1);
    test.equal(counts, { added: 1, removed: 0, changed: 1, moved: 0 });

    handle.stop();
  });
}

Tinytest.addAsync('livedata stub - mutating method args', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  conn.methods({
    mutateArgs: function (arg) {
      arg.foo = 42;
    }
  });

  conn.call('mutateArgs', { foo: 50 }, identity);

  // Method should be called with original arg, not mutated arg.
  let message = JSON.parse(stream.sent.shift());
  test.isUndefined(message.randomSeed);
  test.equal(message, {
    msg: 'method',
    method: 'mutateArgs',
    params: [{ foo: 50 }],
    id: message.id
  });
  test.length(stream.sent, 0);
});

const observeCursor = async function (test, cursor) {
  const counts = { added: 0, removed: 0, changed: 0, moved: 0 };
  const expectedCounts = Object.assign({}, counts);
  const handle = await cursor.observe({
    addedAt: function () {
      counts.added += 1;
    },
    removedAt: function () {
      counts.removed += 1;
    },
    changedAt: function () {
      counts.changed += 1;
    },
    movedTo: function () {
      counts.moved += 1;
    }
  });
  return {
    stop: handle.stop.bind(handle),
    expectCallbacks: function (delta) {
      Object.entries(delta || []).forEach(function ([field, mod]) {
        expectedCounts[field] += mod;
      });
      test.equal(counts, expectedCounts);
    }
  };
};

// method calls another method in simulation. see not sent.
if (Meteor.isClient) {
  Tinytest.addAsync('livedata stub - methods calling methods', async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    const coll_name = Random.id();
    const coll = new Mongo.Collection(coll_name, { connection: conn });

    // setup methods
    conn.methods({
      do_something: async function () {
        await conn.applyAsync('do_something_else', []);
      },
      do_something_else: async function () {
        await coll.insertAsync({ a: 1 }).stubPromise;
      }
    });

    const o = await observeCursor(test, coll.find());

    // we use the applyAsync() instead of callAsync() because we want to control when to "pause"
    // or "continue" the method execution by using the methods stream.receive()
    await conn.applyAsync('do_something', []);

    // see we only send message for outer methods
    const message = testGotMessage(test, stream, {
      msg: 'method',
      method: 'do_something',
      params: [],
      id: '*',
      randomSeed: '*'
    });
    test.length(stream.sent, 0);

    // but inner method runs locally.
    o.expectCallbacks({ added: 1 });
    test.equal(coll.find().count(), 1);
    const docId = (await coll.findOneAsync())._id;
    test.equal(await coll.findOneAsync(), { _id: docId, a: 1 });

    // we get the results
    await stream.receive({ msg: 'result', id: message.id, result: '1234' });

    // get data from the method. data from this doc does not show up yet, but data
    // from another doc does.
    await stream.receive({
      msg: 'added',
      collection: coll_name,
      id: MongoID.idStringify(docId),
      fields: { value: 'tuesday' }
    });
    o.expectCallbacks();
    test.equal(await coll.findOneAsync(docId), { _id: docId, a: 1 });
    await stream.receive({
      msg: 'added',
      collection: coll_name,
      id: 'monkey',
      fields: { value: 'bla' }
    });
    o.expectCallbacks({ added: 1 });
    test.equal(await coll.findOneAsync(docId), { _id: docId, a: 1 });
    const newDoc = await coll.findOneAsync({ value: 'bla' });
    test.isTrue(newDoc);
    test.equal(newDoc, { _id: newDoc._id, value: 'bla' });

    // get method satisfied. all data shows up. the 'a' field is reverted and
    // 'value' field is set.
    await stream.receive({ msg: 'updated', methods: [message.id] });
    o.expectCallbacks({ changed: 1 });
    test.equal(await coll.findOneAsync(docId), { _id: docId, value: 'tuesday' });
    test.equal(await coll.findOneAsync(newDoc._id), { _id: newDoc._id, value: 'bla' });

    o.stop();
  });
}
Tinytest.addAsync('livedata stub - method call before connect', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  const callbackOutput = [];
  conn.call('someMethod', function (err, result) {
    callbackOutput.push(result);
  });
  test.equal(callbackOutput, []);

  // the real stream drops all output pre-connection
  stream.sent.length = 0;

  // Now connect.
  await stream.reset();

  testGotMessage(test, stream, makeConnectMessage());
  testGotMessage(test, stream, {
    msg: 'method',
    method: 'someMethod',
    params: [],
    id: '*'
  });
});

Tinytest.addAsync('livedata stub - reconnect', async function (test, onComplete) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });

  const o = await observeCursor(test, coll.find());

  // subscribe
  let subCallbackFired = false;
  const sub = conn.subscribe('my_data', function () {
    subCallbackFired = true;
  });
  test.isFalse(subCallbackFired);

  let subMessage = JSON.parse(stream.sent.shift());
  test.equal(subMessage, {
    msg: 'sub',
    name: 'my_data',
    params: [],
    id: subMessage.id
  });

  // get some data. it shows up.
  await stream.receive({
    msg: 'added',
    collection: collName,
    id: '1234',
    fields: { a: 1 }
  });

  test.equal(await coll.find({}).count(), 1);
  o.expectCallbacks({ added: 1 });
  test.isFalse(subCallbackFired);

  await stream.receive({
    msg: 'changed',
    collection: collName,
    id: '1234',
    fields: { b: 2 }
  });
  await stream.receive({
    msg: 'ready',
    subs: [subMessage.id] // satisfy sub
  });
  test.isTrue(subCallbackFired);
  subCallbackFired = false; // re-arm for test that it doesn't fire again.

  test.equal(await coll.find({ a: 1, b: 2 }).count(), 1);
  o.expectCallbacks({ changed: 1 });

  // call method.
  let methodCallbackFired = false;
  conn.call('do_something', function () {
    methodCallbackFired = true;
  });

  conn.apply('do_something_else', [], { wait: true }, identity);
  conn.apply('do_something_later', [], identity);

  test.isFalse(methodCallbackFired);

  // The non-wait method should send, but not the wait method.
  let methodMessage = JSON.parse(stream.sent.shift());
  test.isUndefined(methodMessage.randomSeed);
  test.equal(methodMessage, {
    msg: 'method',
    method: 'do_something',
    params: [],
    id: methodMessage.id
  });
  test.equal(stream.sent.length, 0);

  // more data. shows up immediately because there was no relevant method stub.
  await stream.receive({
    msg: 'changed',
    collection: collName,
    id: '1234',
    fields: { c: 3 }
  });
  test.equal(await coll.findOneAsync('1234'), { _id: '1234', a: 1, b: 2, c: 3 });
  o.expectCallbacks({ changed: 1 });

  // stream reset. reconnect!  we send a connect, our pending method, and our
  // sub. The wait method still is blocked.
  await stream.reset();

  testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
  testGotMessage(test, stream, methodMessage);
  testGotMessage(test, stream, subMessage);

  // reconnect with different session id
  await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });

  // resend data. doesn't show up: we're in reconnect quiescence.
  await stream.receive({
    msg: 'added',
    collection: collName,
    id: '1234',
    fields: { a: 1, b: 2, c: 3, d: 4 }
  });
  await stream.receive({
    msg: 'added',
    collection: collName,
    id: '2345',
    fields: { e: 5 }
  });
  test.equal(await coll.findOneAsync('1234'), { _id: '1234', a: 1, b: 2, c: 3 });
  test.isFalse(await coll.findOneAsync('2345'));
  o.expectCallbacks();

  // satisfy and return the method
  await stream.receive({
    msg: 'updated',
    methods: [methodMessage.id]
  });
  test.isFalse(methodCallbackFired);
  await stream.receive({ msg: 'result', id: methodMessage.id, result: 'bupkis' });
  // The callback still doesn't fire (and we don't send the wait method): we're
  // still in global quiescence
  test.isFalse(methodCallbackFired);
  test.equal(stream.sent.length, 0);

  // still no update.
  test.equal(await coll.findOneAsync('1234'), { _id: '1234', a: 1, b: 2, c: 3 });
  test.isFalse(await coll.findOneAsync('2345'));
  o.expectCallbacks();

  // re-satisfy sub
  await stream.receive({ msg: 'ready', subs: [subMessage.id] });

  // now the doc changes and method callback is called, and the wait method is
  // sent. the sub callback isn't re-called.
  test.isTrue(methodCallbackFired);
  test.isFalse(subCallbackFired);
  test.equal(await coll.findOneAsync('1234'), { _id: '1234', a: 1, b: 2, c: 3, d: 4 });
  test.equal(await coll.findOneAsync('2345'), { _id: '2345', e: 5 });
  o.expectCallbacks({ added: 1, changed: 1 });

  let waitMethodMessage = JSON.parse(stream.sent.shift());
  test.isUndefined(waitMethodMessage.randomSeed);
  test.equal(waitMethodMessage, {
    msg: 'method',
    method: 'do_something_else',
    params: [],
    id: waitMethodMessage.id
  });
  test.equal(stream.sent.length, 0);
  await stream.receive({ msg: 'result', id: waitMethodMessage.id, result: 'bupkis' });
  test.equal(stream.sent.length, 0);
  await stream.receive({ msg: 'updated', methods: [waitMethodMessage.id] });

  // wait method done means we can send the third method
  test.equal(stream.sent.length, 1);
  let laterMethodMessage = JSON.parse(stream.sent.shift());
  test.isUndefined(laterMethodMessage.randomSeed);
  test.equal(laterMethodMessage, {
    msg: 'method',
    method: 'do_something_later',
    params: [],
    id: laterMethodMessage.id
  });

  o.stop();
});

if (Meteor.isClient) {
  Tinytest.addAsync('livedata stub - reconnect non-idempotent method', async function (
    test
  ) {
    // This test is for https://github.com/meteor/meteor/issues/6108
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    let firstMethodCallbackFired = false;
    let firstMethodCallbackErrored = false;
    let secondMethodCallbackFired = false;
    let secondMethodCallbackErrored = false;

    // call with noRetry true so that the method should fail to retry on reconnect.
    conn.apply('do_something', [], { noRetry: true }, function (error) {
      firstMethodCallbackFired = true;
      // failure on reconnect should trigger an error.
      if (error && error.error === 'invocation-failed') {
        firstMethodCallbackErrored = true;
      }
    });
    conn.apply('do_something_else', [], { noRetry: true }, function (error) {
      secondMethodCallbackFired = true;
      // failure on reconnect should trigger an error.
      if (error && error.error === 'invocation-failed') {
        secondMethodCallbackErrored = true;
      }
    });

    // The method has not succeeded yet
    test.isFalse(firstMethodCallbackFired);
    test.isFalse(secondMethodCallbackFired);

    // send the methods
    stream.sent.shift();
    stream.sent.shift();
    // reconnect
    await stream.reset();

    // verify that a reconnect message was sent.
    testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
    // Make sure that the stream triggers connection.
    await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });

    //The method callback should fire even though the stream has not sent a response.
    //the callback should have been fired with an error.
    test.isTrue(firstMethodCallbackFired);
    test.isTrue(firstMethodCallbackErrored);
    test.isTrue(secondMethodCallbackFired);
    test.isTrue(secondMethodCallbackErrored);

    // verify that the method message was not sent.
    test.isUndefined(stream.sent.shift());
  });
}

function addReconnectTests(name, testFunc) {
  Tinytest.addAsync(name + ' (deprecated)', async function (test) {
    function deprecatedSetOnReconnect(conn, handler) {
      conn.onReconnect = handler;
    }
    await testFunc.call(this, test, deprecatedSetOnReconnect);
  });

  Tinytest.addAsync(name, async function (test) {
    let stopper;
    function setOnReconnect(conn, handler) {
      stopper && stopper.stop();
      stopper = DDP.onReconnect(function (reconnectingConn) {
        if (reconnectingConn === conn) {
          return handler();
        }
      });
    }
    await testFunc.call(this, test, setOnReconnect);
    stopper && stopper.stop();
  });
}

if (Meteor.isClient) {
  addReconnectTests(
    'livedata stub - reconnect method which only got result',
    async function (test, setOnReconnect) {
      const stream = new StubStream();
      const conn = newConnection(stream);
      await startAndConnect(test, stream);

      const collName = Random.id();
      const coll = new Mongo.Collection(collName, { connection: conn });
      const o = await observeCursor(test, coll.find());

      conn.methods({
        writeSomething: async function () {
          // stub write
          await coll.insertAsync({ foo: 'bar' }).stubPromise;
        }
      });

      test.equal(coll.find({ foo: 'bar' }).count(), 0);

      // Call a method. We'll get the result but not data-done before reconnect.
      const callbackOutput = [];
      const onResultReceivedOutput = [];
      await conn.applyAsync(
        'writeSomething',
        [],
        {
          onResultReceived: function (err, result) {
            onResultReceivedOutput.push(result);
          }
        },
        function (err, result) {
          callbackOutput.push(result);
        }
      );
      // Stub write is visible.
      test.equal(coll.find({ foo: 'bar' }).count(), 1);
      const stubWrittenId = (await coll.findOneAsync({ foo: 'bar' }))._id;
      o.expectCallbacks({ added: 1 });
      // Callback not called.
      test.equal(callbackOutput, []);
      test.equal(onResultReceivedOutput, []);
      // Method sent.
      const methodId = testGotMessage(test, stream, {
        msg: 'method',
        method: 'writeSomething',
        params: [],
        id: '*',
        randomSeed: '*'
      }).id;
      test.equal(stream.sent.length, 0);

      // Get some data.
      await stream.receive({
        msg: 'added',
        collection: collName,
        id: MongoID.idStringify(stubWrittenId),
        fields: { baz: 42 }
      });
      // It doesn't show up yet.
      test.equal(coll.find().count(), 1);
      test.equal(await coll.findOneAsync(stubWrittenId), {
        _id: stubWrittenId,
        foo: 'bar'
      });
      o.expectCallbacks();

      // Get the result.
      await stream.receive({ msg: 'result', id: methodId, result: 'bla' });
      // Data unaffected.
      test.equal(coll.find().count(), 1);
      test.equal(await coll.findOneAsync(stubWrittenId), {
        _id: stubWrittenId,
        foo: 'bar'
      });
      o.expectCallbacks();
      // Callback not called, but onResultReceived is.
      test.equal(callbackOutput, []);
      test.equal(onResultReceivedOutput, ['bla']);

      // Reset stream. Method does NOT get resent, because its result is already
      // in. Reconnect quiescence happens as soon as 'connected' is received because
      // there are no pending methods or subs in need of revival.
      await stream.reset();
      testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
      // Still holding out hope for session resumption, so nothing updated yet.
      test.equal(coll.find().count(), 1);
      test.equal(await coll.findOneAsync(stubWrittenId), {
        _id: stubWrittenId,
        foo: 'bar'
      });
      o.expectCallbacks();
      test.equal(callbackOutput, []);

      // Receive 'connected': time for reconnect quiescence! Data gets updated
      // locally (ie, data is reset) and callback gets called.
      await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });
      test.equal(coll.find().count(), 0);
      o.expectCallbacks({ removed: 1 });
      test.equal(callbackOutput, ['bla']);
      test.equal(onResultReceivedOutput, ['bla']);
      await stream.receive({
        msg: 'added',
        collection: collName,
        id: MongoID.idStringify(stubWrittenId),
        fields: { baz: 42 }
      });
      test.equal(await coll.findOneAsync(stubWrittenId), { _id: stubWrittenId, baz: 42 });
      o.expectCallbacks({ added: 1 });

      // Run method again. We're going to do the same thing this time, except we're
      // also going to use an onReconnect to insert another method at reconnect
      // time, which will delay reconnect quiescence.
      await conn.applyAsync(
        'writeSomething',
        [],
        {
          onResultReceived: function (err, result) {
            onResultReceivedOutput.push(result);
          }
        },
        function (err, result) {
          callbackOutput.push(result);
        }
      );
      // Stub write is visible.
      test.equal(coll.find({ foo: 'bar' }).count(), 1);
      const stubWrittenId2 = (await coll.findOneAsync({ foo: 'bar' }))._id;
      o.expectCallbacks({ added: 1 });
      // Callback not called.
      test.equal(callbackOutput, ['bla']);
      test.equal(onResultReceivedOutput, ['bla']);
      // Method sent.
      const methodId2 = testGotMessage(test, stream, {
        msg: 'method',
        method: 'writeSomething',
        params: [],
        id: '*',
        randomSeed: '*'
      }).id;
      test.equal(stream.sent.length, 0);

      // Get some data.
      await stream.receive({
        msg: 'added',
        collection: collName,
        id: MongoID.idStringify(stubWrittenId2),
        fields: { baz: 42 }
      });
      // It doesn't show up yet.
      test.equal(coll.find().count(), 2);
      test.equal(await coll.findOneAsync(stubWrittenId2), {
        _id: stubWrittenId2,
        foo: 'bar'
      });
      o.expectCallbacks();

      // Get the result.
      await stream.receive({ msg: 'result', id: methodId2, result: 'blab' });
      // Data unaffected.
      test.equal(coll.find().count(), 2);
      test.equal(await coll.findOneAsync(stubWrittenId2), {
        _id: stubWrittenId2,
        foo: 'bar'
      });
      o.expectCallbacks();
      // Callback not called, but onResultReceived is.
      test.equal(callbackOutput, ['bla']);
      test.equal(onResultReceivedOutput, ['bla', 'blab']);
      setOnReconnect(conn, function () {
        conn.call('slowMethod', function (err, result) {
          callbackOutput.push(result);
        });
      });

      // Reset stream. Method does NOT get resent, because its result is already in,
      // but slowMethod gets called via onReconnect. Reconnect quiescence is now
      // blocking on slowMethod.
      await stream.reset();
      testGotMessage(test, stream, makeConnectMessage(SESSION_ID + 1, conn._receivedCount));
      const slowMethodId = testGotMessage(test, stream, {
        msg: 'method',
        method: 'slowMethod',
        params: [],
        id: '*'
      }).id;
      // Still holding out hope for session resumption, so nothing updated yet.
      test.equal(coll.find().count(), 2);
      test.equal(await coll.findOneAsync(stubWrittenId2), {
        _id: stubWrittenId2,
        foo: 'bar'
      });
      o.expectCallbacks();
      test.equal(callbackOutput, ['bla']);

      // Receive 'connected'... but no reconnect quiescence yet due to slowMethod.
      await stream.receive({ msg: 'connected', session: SESSION_ID + 2 });
      test.equal(coll.find().count(), 2);
      test.equal(await coll.findOneAsync(stubWrittenId2), {
        _id: stubWrittenId2,
        foo: 'bar'
      });
      o.expectCallbacks();
      test.equal(callbackOutput, ['bla']);

      // Receive data matching our stub. It doesn't take effect yet.
      await stream.receive({
        msg: 'added',
        collection: collName,
        id: MongoID.idStringify(stubWrittenId2),
        fields: { foo: 'bar' }
      });
      o.expectCallbacks();

      // slowMethod is done writing, so we get full reconnect quiescence (but no
      // slowMethod callback)... ie, a reset followed by applying the data we just
      // got, as well as calling the callback from the method that half-finished
      // before reset. The net effect is deleting doc 'stubWrittenId'.
      await stream.receive({ msg: 'updated', methods: [slowMethodId] });
      test.equal(coll.find().count(), 1);
      test.equal(await coll.findOneAsync(stubWrittenId2), {
        _id: stubWrittenId2,
        foo: 'bar'
      });
      o.expectCallbacks({ removed: 1 });
      test.equal(callbackOutput, ['bla', 'blab']);

      // slowMethod returns a value now.
      await stream.receive({ msg: 'result', id: slowMethodId, result: 'slow' });
      o.expectCallbacks();
      test.equal(callbackOutput, ['bla', 'blab', 'slow']);

      o.stop();
    }
  );
}
Tinytest.addAsync('livedata stub - reconnect method which only got data', async function (
  test
) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);

  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  const o = await observeCursor(test, coll.find());

  // Call a method. We'll get the data-done message but not the result before
  // reconnect.
  const callbackOutput = [];
  const onResultReceivedOutput = [];
  conn.apply(
    'doLittle',
    [],
    {
      onResultReceived: function (err, result) {
        onResultReceivedOutput.push(result);
      }
    },
    function (err, result) {
      callbackOutput.push(result);
    }
  );
  // Callbacks not called.
  test.equal(callbackOutput, []);
  test.equal(onResultReceivedOutput, []);
  // Method sent.
  const methodId = testGotMessage(test, stream, {
    msg: 'method',
    method: 'doLittle',
    params: [],
    id: '*'
  }).id;
  test.equal(stream.sent.length, 0);

  // Get some data.
  await stream.receive({
    msg: 'added',
    collection: collName,
    id: 'photo',
    fields: { baz: 42 }
  });
  // It shows up instantly because the stub didn't write anything.
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('photo'), { _id: 'photo', baz: 42 });
  o.expectCallbacks({ added: 1 });

  // Get the data-done message.
  await stream.receive({ msg: 'updated', methods: [methodId] });
  // Data still here.
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('photo'), { _id: 'photo', baz: 42 });
  o.expectCallbacks();
  // Method callback not called yet (no result yet).
  test.equal(callbackOutput, []);
  test.equal(onResultReceivedOutput, []);

  // Reset stream. Method gets resent (with same ID), and blocks reconnect
  // quiescence.
  await stream.reset();
  testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
  testGotMessage(test, stream, {
    msg: 'method',
    method: 'doLittle',
    params: [],
    id: methodId
  });
  // Still holding out hope for session resumption, so nothing updated yet.
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('photo'), { _id: 'photo', baz: 42 });
  o.expectCallbacks();
  test.equal(callbackOutput, []);
  test.equal(onResultReceivedOutput, []);

  // Receive 'connected'. Still blocking on reconnect quiescence.
  await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('photo'), { _id: 'photo', baz: 42 });
  o.expectCallbacks();
  test.equal(callbackOutput, []);
  test.equal(onResultReceivedOutput, []);

  // Receive method result. onResultReceived is called but the main callback
  // isn't (ie, we don't get confused by the fact that we got data-done the
  // *FIRST* time through).
  await stream.receive({ msg: 'result', id: methodId, result: 'res' });
  test.equal(callbackOutput, []);
  test.equal(onResultReceivedOutput, ['res']);

  // Now we get data-done. Collection is reset and callback is called.
  await stream.receive({ msg: 'updated', methods: [methodId] });
  test.equal(coll.find().count(), 0);
  o.expectCallbacks({ removed: 1 });
  test.equal(callbackOutput, ['res']);
  test.equal(onResultReceivedOutput, ['res']);

  o.stop();
});
if (Meteor.isClient) {
  Tinytest.addAsync('livedata stub - multiple stubs same doc', async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);
    await startAndConnect(test, stream);

    const collName = Random.id();
    const coll = new Mongo.Collection(collName, { connection: conn });
    const o = await observeCursor(test, coll.find());

    conn.methods({
      insertSomething: async function () {
        // stub write
        await coll.insertAsync({ foo: 'bar' }).stubPromise;
      },
      updateIt: async function (id) {
        await coll.updateAsync(id, { $set: { baz: 42 } }).stubPromise;
      }
    });

    test.equal(coll.find().count(), 0);

    // Call the insert method.
    await conn.applyAsync('insertSomething', []);
    // Stub write is visible.
    test.equal(coll.find({ foo: 'bar' }).count(), 1);
    const stubWrittenId = (await coll.findOneAsync({ foo: 'bar' }))._id;
    o.expectCallbacks({ added: 1 });
    // Method sent.
    const insertMethodId = testGotMessage(test, stream, {
      msg: 'method',
      method: 'insertSomething',
      params: [],
      id: '*',
      randomSeed: '*'
    }).id;
    test.equal(stream.sent.length, 0);

    // Call update method.
    await conn.applyAsync('updateIt', [stubWrittenId]);
    // This stub write is visible too.
    test.equal(coll.find().count(), 1);
    test.equal(await coll.findOneAsync(stubWrittenId), {
      _id: stubWrittenId,
      foo: 'bar',
      baz: 42
    });
    o.expectCallbacks({ changed: 1 });
    // Method sent.
    const updateMethodId = testGotMessage(test, stream, {
      msg: 'method',
      method: 'updateIt',
      params: [stubWrittenId],
      id: '*'
    }).id;
    test.equal(stream.sent.length, 0);

    // Get some data... slightly different than what we wrote.
    await stream.receive({
      msg: 'added',
      collection: collName,
      id: MongoID.idStringify(stubWrittenId),
      fields: {
        foo: 'barb',
        other: 'field',
        other2: 'bla'
      }
    });
    // It doesn't show up yet.
    test.equal(coll.find().count(), 1);
    test.equal(await coll.findOneAsync(stubWrittenId), {
      _id: stubWrittenId,
      foo: 'bar',
      baz: 42
    });
    o.expectCallbacks();

    // And get the first method-done. Still no updates to minimongo: we can't
    // quiesce the doc until the second method is done.
    await stream.receive({ msg: 'updated', methods: [insertMethodId] });
    test.equal(coll.find().count(), 1);
    test.equal(await coll.findOneAsync(stubWrittenId), {
      _id: stubWrittenId,
      foo: 'bar',
      baz: 42
    });
    o.expectCallbacks();

    // More data. Not quite what we wrote. Also ignored for now.
    await stream.receive({
      msg: 'changed',
      collection: collName,
      id: MongoID.idStringify(stubWrittenId),
      fields: { baz: 43 },
      cleared: ['other']
    });
    test.equal(coll.find().count(), 1);
    test.equal(await coll.findOneAsync(stubWrittenId), {
      _id: stubWrittenId,
      foo: 'bar',
      baz: 42
    });
    o.expectCallbacks();

    // Second data-ready. Now everything takes effect!
    await stream.receive({ msg: 'updated', methods: [updateMethodId] });
    test.equal(coll.find().count(), 1);
    test.equal(await coll.findOneAsync(stubWrittenId), {
      _id: stubWrittenId,
      foo: 'barb',
      other2: 'bla',
      baz: 43
    });
    o.expectCallbacks({ changed: 1 });

    o.stop();
  });
}

if (Meteor.isClient) {
  Tinytest.addAsync(
    "livedata stub - unsent methods don't block quiescence",
    async function (test) {
      // This test is for https://github.com/meteor/meteor/issues/555

      const stream = new StubStream();
      const conn = newConnection(stream);
      await startAndConnect(test, stream);

      const collName = Random.id();
      const coll = new Mongo.Collection(collName, { connection: conn });

      conn.methods({
        insertSomething: async function () {
          // stub write
          await coll.insertAsync({ foo: 'bar' }).stubPromise;
        }
      });

      test.equal(coll.find().count(), 0);

      // Call a random method (no-op)
      conn.call('no-op', identity);
      // Call a wait method
      conn.apply('no-op', [], { wait: true }, identity);
      // Call a method with a stub that writes.
      await conn.applyAsync('insertSomething', []);

      // Stub write is visible.
      test.equal(coll.find({ foo: 'bar' }).count(), 1);
      const stubWrittenId = await coll.findOneAsync({ foo: 'bar' })._id;

      // first method sent
      const firstMethodId = testGotMessage(test, stream, {
        msg: 'method',
        method: 'no-op',
        params: [],
        id: '*'
      }).id;
      test.equal(stream.sent.length, 0);

      // ack the first method
      await stream.receive({ msg: 'updated', methods: [firstMethodId] });
      await stream.receive({ msg: 'result', id: firstMethodId });

      // Wait method sent.
      const waitMethodId = testGotMessage(test, stream, {
        msg: 'method',
        method: 'no-op',
        params: [],
        id: '*'
      }).id;
      test.equal(stream.sent.length, 0);

      // ack the wait method
      await stream.receive({ msg: 'updated', methods: [waitMethodId] });
      await stream.receive({ msg: 'result', id: waitMethodId });

      // insert method sent.
      const insertMethodId = testGotMessage(test, stream, {
        msg: 'method',
        method: 'insertSomething',
        params: [],
        id: '*',
        randomSeed: '*'
      }).id;
      test.equal(stream.sent.length, 0);

      // ack the insert method
      await stream.receive({ msg: 'updated', methods: [insertMethodId] });
      await stream.receive({ msg: 'result', id: insertMethodId });

      // simulation reverted.
      test.equal(coll.find({ foo: 'bar' }).count(), 0);
    }
  );
}
Tinytest.addAsync('livedata stub - reactive resub', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  const readiedSubs = {};
  const markAllReady = async function () {
    // synthesize a "ready" message in response to any "sub"
    // message with an id we haven't seen before
    for (let msg of stream.sent) {
      msg = JSON.parse(msg);
      if (msg.msg === 'sub' && !has(readiedSubs, msg.id)) {
        await stream.receive({ msg: 'ready', subs: [msg.id] });
        readiedSubs[msg.id] = true;
      }
    }
  };

  const fooArg = new ReactiveVar('A');
  let fooReady = 0;

  let inner;
  const outer = Tracker.autorun(function () {
    inner = Tracker.autorun(function () {
      conn.subscribe('foo-sub', fooArg.get(), function () {
        fooReady++;
      });
    });
  });

  await markAllReady();
  let message = JSON.parse(stream.sent.shift());
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo-sub', params: ['A'] });
  test.equal(fooReady, 1);

  // Rerun the inner autorun with different subscription
  // arguments.
  fooArg.set('B');
  test.isTrue(inner.invalidated);
  Tracker.flush();
  test.isFalse(inner.invalidated);
  await markAllReady();
  message = JSON.parse(stream.sent.shift());
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo-sub', params: ['B'] });
  message = JSON.parse(stream.sent.shift());
  delete message.id;
  test.equal(message, { msg: 'unsub' });
  test.equal(fooReady, 2);

  // Rerun inner again with same args; should be no re-sub.
  inner.invalidate();
  test.isTrue(inner.invalidated);
  Tracker.flush();
  test.isFalse(inner.invalidated);
  await markAllReady();
  test.isUndefined(stream.sent.shift());
  test.isUndefined(stream.sent.shift());
  test.equal(fooReady, 3);

  // Rerun outer!  Should still be no re-sub even though
  // the inner computation is stopped and a new one is
  // started.
  outer.invalidate();
  test.isTrue(inner.invalidated);
  Tracker.flush();
  test.isFalse(inner.invalidated);
  await markAllReady();
  test.isUndefined(stream.sent.shift());
  test.equal(fooReady, 4);

  // Change the subscription.  Now we should get an onReady.
  fooArg.set('C');
  Tracker.flush();
  await markAllReady();
  message = JSON.parse(stream.sent.shift());
  delete message.id;
  test.equal(message, { msg: 'sub', name: 'foo-sub', params: ['C'] });
  message = JSON.parse(stream.sent.shift());
  delete message.id;
  test.equal(message, { msg: 'unsub' });
  test.equal(fooReady, 5);
});

Tinytest.add('livedata connection - reactive userId', function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  test.equal(conn.userId(), null);
  conn.setUserId(1337);
  test.equal(conn.userId(), 1337);
});

Tinytest.addAsync('livedata connection - two wait methods', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);

  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });

  // setup method
  conn.methods({ do_something: function (x) { } });

  const responses = [];
  conn.apply('do_something', ['one!'], function () {
    responses.push('one');
  });
  let one_message = JSON.parse(stream.sent.shift());
  test.equal(one_message.params, ['one!']);

  conn.apply('do_something', ['two!'], { wait: true }, function () {
    responses.push('two');
  });
  // 'two!' isn't sent yet, because it's a wait method.
  test.equal(stream.sent.length, 0);

  conn.apply('do_something', ['three!'], function () {
    responses.push('three');
  });
  conn.apply('do_something', ['four!'], function () {
    responses.push('four');
  });

  conn.apply('do_something', ['five!'], { wait: true }, function () {
    responses.push('five');
  });

  conn.apply('do_something', ['six!'], function () {
    responses.push('six');
  });

  // Verify that we did not send any more methods since we are still waiting on
  // 'one!'.
  test.equal(stream.sent.length, 0);

  // Receive some data. "one" is not a wait method and there are no stubs, so it
  // gets applied immediately.
  test.equal(coll.find().count(), 0);
  await stream.receive({
    msg: 'added',
    collection: collName,
    id: 'foo',
    fields: { x: 1 }
  });
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('foo'), { _id: 'foo', x: 1 });

  // Let "one!" finish. Both messages are required to fire the callback.
  await stream.receive({ msg: 'result', id: one_message.id });
  test.equal(responses, []);
  await stream.receive({ msg: 'updated', methods: [one_message.id] });
  test.equal(responses, ['one']);

  // Now we've send out "two!".
  let two_message = JSON.parse(stream.sent.shift());
  test.equal(two_message.params, ['two!']);

  // But still haven't sent "three!".
  test.equal(stream.sent.length, 0);

  // Receive more data. "two" is a wait method, so the data doesn't get applied
  // yet.
  await stream.receive({
    msg: 'changed',
    collection: collName,
    id: 'foo',
    fields: { y: 3 }
  });
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('foo'), { _id: 'foo', x: 1 });

  // Let "two!" finish, with its end messages in the opposite order to "one!".
  await stream.receive({ msg: 'updated', methods: [two_message.id] });
  test.equal(responses, ['one']);
  test.equal(stream.sent.length, 0);
  // data-done message is enough to allow data to be written.
  test.equal(coll.find().count(), 1);
  test.equal(await coll.findOneAsync('foo'), { _id: 'foo', x: 1, y: 3 });
  await stream.receive({ msg: 'result', id: two_message.id });
  test.equal(responses, ['one', 'two']);

  // Verify that we just sent "three!" and "four!" now that we got
  // responses for "one!" and "two!"
  test.equal(stream.sent.length, 2);
  let three_message = JSON.parse(stream.sent.shift());
  test.equal(three_message.params, ['three!']);
  let four_message = JSON.parse(stream.sent.shift());
  test.equal(four_message.params, ['four!']);

  // Out of order response is OK for non-wait methods.
  await stream.receive({ msg: 'result', id: three_message.id });
  await stream.receive({ msg: 'result', id: four_message.id });
  await stream.receive({ msg: 'updated', methods: [four_message.id] });
  test.equal(responses, ['one', 'two', 'four']);
  test.equal(stream.sent.length, 0);

  // Let three finish too.
  await stream.receive({ msg: 'updated', methods: [three_message.id] });
  test.equal(responses, ['one', 'two', 'four', 'three']);

  // Verify that we just sent "five!" (the next wait method).
  test.equal(stream.sent.length, 1);
  let five_message = JSON.parse(stream.sent.shift());
  test.equal(five_message.params, ['five!']);
  test.equal(responses, ['one', 'two', 'four', 'three']);

  // Let five finish.
  await stream.receive({ msg: 'result', id: five_message.id });
  await stream.receive({ msg: 'updated', methods: [five_message.id] });
  test.equal(responses, ['one', 'two', 'four', 'three', 'five']);

  let six_message = JSON.parse(stream.sent.shift());
  test.equal(six_message.params, ['six!']);
});

addReconnectTests(
  'livedata connection - onReconnect prepends messages correctly with a wait method',
  async function (test, setOnReconnect) {
    const stream = new StubStream();
    const conn = newConnection(stream);
    await startAndConnect(test, stream);

    // setup method
    conn.methods({ do_something: function (x) { } });

    setOnReconnect(conn, function () {
      conn.apply('do_something', ['reconnect zero'], identity);
      conn.apply('do_something', ['reconnect one'], identity);
      conn.apply('do_something', ['reconnect two'], { wait: true }, identity);
      conn.apply('do_something', ['reconnect three'], identity);
    });

    conn.apply('do_something', ['one'], identity);
    conn.apply('do_something', ['two'], { wait: true }, identity);
    conn.apply('do_something', ['three'], identity);

    // reconnect
    stream.sent = [];
    await stream.reset();
    testGotMessage(test, stream, makeConnectMessage(conn._lastSessionId, conn._receivedCount));

    // Test that we sent what we expect to send, and we're blocked on
    // what we expect to be blocked. The subsequent logic to correctly
    // read the wait flag is tested separately.
    test.equal(
      stream.sent.map(function (msg) {
        return JSON.parse(msg).params[0];
      }),
      ['reconnect zero', 'reconnect one']
    );

    // white-box test:
    test.equal(
      conn._outstandingMethodBlocks.map(function (block) {
        return [
          block.wait,
          block.methods.map(function (method) {
            return method._message.params[0];
          })
        ];
      }),
      [
        [false, ['reconnect zero', 'reconnect one']],
        [true, ['reconnect two']],
        [false, ['reconnect three', 'one']],
        [true, ['two']],
        [false, ['three']]
      ]
    );
  }
);

Tinytest.addAsync('livedata connection - ping without id', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);

  await stream.receive({ msg: 'ping' });
  testGotMessage(test, stream, { msg: 'pong' });
});

Tinytest.addAsync('livedata connection - ping with id', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);

  const id = Random.id();
  await stream.receive({ msg: 'ping', id: id });
  testGotMessage(test, stream, { msg: 'pong', id: id });
});

DDPCommon.SUPPORTED_DDP_VERSIONS.forEach(function (version) {
  Tinytest.addAsync('livedata connection - ping from ' + version, function (
    test,
    onComplete
  ) {
    const connection = new Connection(getSelfConnectionUrl(), {
      reloadWithOutstanding: true,
      supportedDDPVersions: [version],
      onDDPVersionNegotiationFailure: function () {
        test.fail();
        onComplete();
      },
      onConnected: function () {
        test.equal(connection._version, version);
        // It's a little naughty to access _stream and _send, but it works...
        connection._stream.on('message', function (json) {
          let msg = JSON.parse(json);
          let done = false;
          if (msg.msg === 'pong') {
            test.notEqual(version, 'pre1');
            done = true;
          } else if (msg.msg === 'error') {
            // Version pre1 does not play ping-pong
            test.equal(version, 'pre1');
            done = true;
          } else {
            Meteor._debug('Got unexpected message: ' + json);
          }
          if (done) {
            connection._stream.disconnect({ _permanent: true });
            onComplete();
          }
        });
        connection._send({ msg: 'ping' });
      }
    });
  });
});

const getSelfConnectionUrl = function () {
  if (Meteor.isClient) {
    let ddpUrl = Meteor._relativeToSiteRootUrl('/');
    if (typeof __meteor_runtime_config__ !== 'undefined') {
      if (__meteor_runtime_config__.DDP_DEFAULT_CONNECTION_URL)
        ddpUrl = __meteor_runtime_config__.DDP_DEFAULT_CONNECTION_URL;
    }
    return ddpUrl;
  } else {
    return Meteor.absoluteUrl();
  }
};

if (Meteor.isServer) {
  Meteor.methods({
    reverse: function (arg) {
      // Return something notably different from reverse.meteor.com.
      return (
        arg
          .split('')
          .reverse()
          .join('') + ' LOCAL'
      );
    }
  });
}

testAsyncMulti('livedata connection - reconnect to a different server', [
  function (test, expect) {
    const self = this;
    // Use TLS directly: the HTTP endpoint redirects WebSocket upgrade requests.
    self.conn = DDP.connect('https://reverse.meteor.com');
    pollUntil(
      expect,
      function () {
        return self.conn.status().connected;
      },
      5000,
      100,
      false
    );
  },
  function (test, expect) {
    const self = this;
    self.doTest = self.conn.status().connected;
    if (self.doTest) {
      self.conn.call(
        'reverse',
        'foo',
        expect(function (err, res) {
          test.equal(res, 'oof');
        })
      );
    }
  },
  function (test, expect) {
    const self = this;
    if (self.doTest) {
      self.conn.reconnect({ url: getSelfConnectionUrl() });
      self.conn.call(
        'reverse',
        'bar',
        expect(function (err, res) {
          test.equal(res, 'rab LOCAL');
        })
      );
    }
  }
]);

// Stores filled before the first connection (the offline package's device
// copy) are replaced by the server's data in one batch, as on a reconnection:
// with _resetStoresOnConnect, the reset waits for the subscriptions that are
// ready.
Tinytest.addAsync('livedata connection - reset waits for the ready subscriptions on first connect', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  coll._collection.insert({ _id: 'kept', a: 1 });
  coll._collection.insert({ _id: 'gone', a: 2 });
  const sub = conn.subscribe('my_data');
  // Marked ready before the server answered, as the offline package does for
  // the documents it loaded; the other subscription is not, and never answers.
  conn._subscriptions[sub.subscriptionId].ready = true;
  conn.subscribe('other_data');
  conn._resetStoresOnConnect = true;

  stream.sent.length = 0;
  await stream.reset();
  testGotMessage(test, stream, makeConnectMessage());
  const subMessage = JSON.parse(stream.sent.shift());
  test.equal(subMessage.msg, 'sub');
  test.equal(JSON.parse(stream.sent.shift()).msg, 'sub');
  await stream.receive({ msg: 'connected', session: SESSION_ID });
  test.isFalse(conn._resetStoresOnConnect, 'consumed by the first connection');
  test.equal(Object.keys(conn._subsBeingRevived), [sub.subscriptionId], 'only the ready subscription is waited for');
  test.equal(await coll.find({}).count(), 2, 'not reset on connected');

  await stream.receive({ msg: 'added', collection: collName, id: 'kept', fields: { a: 1 } });
  await stream.receive({ msg: 'added', collection: collName, id: 'new', fields: { a: 3 } });
  test.equal(await coll.find({}).count(), 2, 'buffered until the subscription is ready');

  await stream.receive({ msg: 'ready', subs: [subMessage.id] });
  const ids = (await coll.find({}, { sort: { _id: 1 } }).fetchAsync()).map((doc) => doc._id);
  test.equal(ids, ['kept', 'new'], 'reset and server data applied together');
  test.isTrue(sub.ready());
});

Tinytest.addAsync('livedata connection - without a ready subscription, the first connect resets at once', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  coll._collection.insert({ _id: 'gone', a: 1 });
  conn.subscribe('my_data');
  conn._resetStoresOnConnect = true;

  stream.sent.length = 0;
  await stream.reset();
  await stream.receive({ msg: 'connected', session: SESSION_ID });
  test.equal(Object.keys(conn._subsBeingRevived), []);
  test.equal(await coll.find({}).count(), 0, 'reset on connected');
});

Tinytest.addAsync('livedata connection - a reset on connect asks for a new session', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);
  conn._resetStoresOnConnect = true;
  stream.sent.length = 0;
  await stream.reset();
  const connectMessage = JSON.parse(stream.sent.shift());
  test.equal(connectMessage.msg, 'connect');
  test.isUndefined(connectMessage.session, 'no session to resume');
});

// A new session resets the stores once its subscriptions are answered. If the
// connection drops before that and the server resumes that session, the reset
// is still owed: the stores still hold the previous session's data.
Tinytest.addAsync('livedata connection - a resumed session keeps the reset it still owes', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);
  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  const sub = conn.subscribe('my_data');
  stream.sent.length = 0;
  await stream.receive({ msg: 'added', collection: collName, id: 'gone', fields: { a: 1 } });
  await stream.receive({ msg: 'ready', subs: [sub.subscriptionId] });
  test.isTrue(sub.ready());

  // The connection drops and the server starts a new session.
  await stream.reset();
  await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });
  // It drops again before the subscription is answered, and the server
  // resumes the new session.
  await stream.reset();
  await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });
  test.equal(Object.keys(conn._subsBeingRevived), [sub.subscriptionId], 'still waited for');
  await stream.receive({ msg: 'added', collection: collName, id: 'new', fields: { a: 2 } });
  await stream.receive({ msg: 'ready', subs: [sub.subscriptionId] });
  const ids = (await coll.find({}).fetchAsync()).map((doc) => doc._id);
  test.equal(ids, ['new'], 'the reset the new session asked for is applied');
});

Tinytest.addAsync('livedata connection - _stopWaitingForSubscriptions applies the buffered data', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  coll._collection.insert({ _id: 'gone', a: 1 });
  const sub = conn.subscribe('never_ready');
  conn._subscriptions[sub.subscriptionId].ready = true;
  conn._resetStoresOnConnect = true;

  stream.sent.length = 0;
  await stream.reset();
  await stream.receive({ msg: 'connected', session: SESSION_ID });
  stream.sent.length = 0;
  const results = [];
  conn.call('do_something', (error, result) => results.push(result));
  const methodMessage = JSON.parse(stream.sent.shift());
  test.equal(methodMessage.msg, 'method');
  await stream.receive({ msg: 'added', collection: collName, id: 'new', fields: { a: 2 } });
  await stream.receive({ msg: 'result', id: methodMessage.id, result: 'done' });
  await stream.receive({ msg: 'updated', methods: [methodMessage.id] });
  test.equal(results, [], 'the callback waits for the data');
  test.equal(await coll.find({}).count(), 1, 'the copy is still there');

  await conn._stopWaitingForSubscriptions(['unknown']);
  test.equal(Object.keys(conn._subsBeingRevived), [sub.subscriptionId], 'an unknown id changes nothing');
  await conn._stopWaitingForSubscriptions([sub.subscriptionId]);
  test.equal(Object.keys(conn._subsBeingRevived), []);
  const ids = (await coll.find({}).fetchAsync()).map((doc) => doc._id);
  test.equal(ids, ['new'], 'reset and buffered data applied together');
  test.equal(results, ['done'], 'the callback ran once the data was visible');
});

Tinytest.addAsync('livedata connection - first connect with a ready subscription tracks blocking methods without reset', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  const sub = conn.subscribe('my_data');
  conn._subscriptions[sub.subscriptionId].ready = true;
  conn.call('slow_method');

  stream.sent.length = 0;
  await stream.reset();
  const connectMsg = JSON.parse(stream.sent.shift());
  test.equal(connectMsg.msg, 'connect');
  const methodMsg = JSON.parse(stream.sent.shift());
  test.equal(methodMsg.msg, 'method');
  await stream.receive({ msg: 'connected', session: SESSION_ID });
  test.isFalse(conn._resetStores);
  test.equal(Object.keys(conn._subsBeingRevived), [sub.subscriptionId]);
  test.equal(Object.keys(conn._methodsBlockingQuiescence), [methodMsg.id]);
});

Tinytest.addAsync('livedata connection - _stopWaitingForSubscriptions keeps quiescence while draining buffered messages', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  const collName = Random.id();
  const coll = new Mongo.Collection(collName, { connection: conn });
  const sub = conn.subscribe('never_ready');
  conn._subscriptions[sub.subscriptionId].ready = true;
  conn._resetStoresOnConnect = true;

  stream.sent.length = 0;
  await stream.reset();
  await stream.receive({ msg: 'connected', session: SESSION_ID });
  await stream.receive({ msg: 'added', collection: collName, id: 'a', fields: { step: 1 } });

  // Interleave a changed message while the drain is awaiting _process_added:
  // _waitingForQuiescence must stay true so the changed message buffers and
  // applies after the added message in order.
  const originalProcessAdded = conn._process_added.bind(conn);
  let sawQuiescenceDuringDrain = false;
  let injected = false;
  conn._process_added = async (msg, updates) => {
    sawQuiescenceDuringDrain = conn._waitingForQuiescence();
    if (!injected) {
      injected = true;
      await stream.receive({ msg: 'changed', collection: collName, id: 'a', fields: { step: 2 } });
    }
    return originalProcessAdded(msg, updates);
  };

  await conn._stopWaitingForSubscriptions([sub.subscriptionId]);
  test.isTrue(sawQuiescenceDuringDrain, 'quiescence stayed active during async drain');
  test.isFalse(conn._waitingForQuiescence(), 'quiescence cleared once drain finished');
  const doc = await coll.findOneAsync('a');
  test.equal(doc && doc.step, 2, 'interleaved changed message applied after added');
});

Tinytest.addAsync(
  'livedata connection - version negotiation requires renegotiating',
  function (test, onComplete) {
    const connection = new Connection(getSelfConnectionUrl(), {
      reloadWithOutstanding: true,
      supportedDDPVersions: ['garbled', DDPCommon.SUPPORTED_DDP_VERSIONS[0]],
      onDDPVersionNegotiationFailure: function () {
        test.fail();
        onComplete();
      },
      onConnected: function () {
        test.equal(connection._version, DDPCommon.SUPPORTED_DDP_VERSIONS[0]);
        connection._stream.disconnect({ _permanent: true });
        onComplete();
      }
    });
  }
);

Tinytest.addAsync('livedata connection - version negotiation error', function (
  test,
  onComplete
) {
  const connection = new Connection(getSelfConnectionUrl(), {
    reloadWithOutstanding: true,
    supportedDDPVersions: ['garbled', 'more garbled'],
    onDDPVersionNegotiationFailure: function () {
      test.equal(connection.status().status, 'failed');
      test.matches(
        connection.status().reason,
        /DDP version negotiation failed/
      );
      test.isFalse(connection.status().connected);
      onComplete();
    },
    onConnected: function () {
      test.fail();
      onComplete();
    }
  });
});

addReconnectTests(
  'livedata connection - onReconnect prepends messages correctly without a wait method',
  async function (test, setOnReconnect) {
    const stream = new StubStream();
    const conn = newConnection(stream);
    await startAndConnect(test, stream);

    // setup method
    conn.methods({ do_something: function (x) { } });

    setOnReconnect(conn, function () {
      conn.apply('do_something', ['reconnect one'], identity);
      conn.apply('do_something', ['reconnect two'], identity);
      conn.apply('do_something', ['reconnect three'], identity);
    });

    conn.apply('do_something', ['one'], identity);
    conn.apply('do_something', ['two'], { wait: true }, identity);
    conn.apply('do_something', ['three'], { wait: true }, identity);
    conn.apply('do_something', ['four'], identity);

    // reconnect
    stream.sent = [];
    await stream.reset();
    testGotMessage(test, stream, makeConnectMessage(conn._lastSessionId, conn._receivedCount));

    // Test that we sent what we expect to send, and we're blocked on
    // what we expect to be blocked. The subsequent logic to correctly
    // read the wait flag is tested separately.
    test.equal(
      stream.sent.map(function (msg) {
        return JSON.parse(msg).params[0];
      }),
      ['reconnect one', 'reconnect two', 'reconnect three', 'one']
    );

    // white-box test:
    test.equal(
      conn._outstandingMethodBlocks.map(function (block) {
        return [
          block.wait,
          block.methods.map(function (method) {
            return method._message.params[0];
          })
        ];
      }),
      [
        [false, ['reconnect one', 'reconnect two', 'reconnect three', 'one']],
        [true, ['two']],
        [true, ['three']],
        [false, ['four']]
      ]
    );
  }
);

addReconnectTests(
  'livedata connection - onReconnect with sent messages',
  async function (test, setOnReconnect) {
    const stream = new StubStream();
    const conn = newConnection(stream);
    await startAndConnect(test, stream);

    // setup method
    conn.methods({ do_something: function (x) { } });

    setOnReconnect(conn, function () {
      conn.apply('do_something', ['login'], { wait: true }, identity);
    });

    conn.apply('do_something', ['one'], identity);

    // initial connect
    stream.sent = [];
    await stream.reset();
    testGotMessage(test, stream, makeConnectMessage(conn._lastSessionId, conn._receivedCount));

    // Test that we sent just the login message.
    const loginId = testGotMessage(test, stream, {
      msg: 'method',
      method: 'do_something',
      params: ['login'],
      id: '*'
    }).id;

    // we connect.
    await stream.receive({ msg: 'connected', session: Random.id() });
    test.length(stream.sent, 0);

    // login got result (but not yet data)
    await stream.receive({ msg: 'result', id: loginId, result: 'foo' });
    test.length(stream.sent, 0);

    // login got data. now we send next method.
    await stream.receive({ msg: 'updated', methods: [loginId] });

    testGotMessage(test, stream, {
      msg: 'method',
      method: 'do_something',
      params: ['one'],
      id: '*'
    }).id;
  }
);

if (Meteor.isClient) {
  // Client only: the server's observe drivers use Promise.allSettled too.
  addReconnectTests(
    'livedata connection - onReconnect re-sends outstanding methods once an async callback settles, without Promise.allSettled',
    async function (test, setOnReconnect) {
      const stream = new StubStream();
      const conn = newConnection(stream);
      await startAndConnect(test, stream);

      conn.methods({ do_something: function (x) { } });

      // Like accounts-base's resume login, the callback returns a promise.
      // It rejects: outstanding methods are re-sent whatever its outcome.
      let settleReconnect;
      setOnReconnect(conn, function () {
        return new Promise(function (resolve, reject) {
          settleReconnect = reject;
        });
      });

      let result;
      conn.apply('do_something', ['one'], function (error, value) {
        result = value;
      });
      const methodMessage = testGotMessage(test, stream, {
        msg: 'method',
        method: 'do_something',
        params: ['one'],
        id: '*'
      });

      // Browsers without Promise.allSettled (Chrome < 76, Safari < 13).
      const allSettled = Object.getOwnPropertyDescriptor(Promise, 'allSettled');
      delete Promise.allSettled;
      try {
        await stream.reset();
        testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
        // Nothing is re-sent until the callback settles.
        test.length(stream.sent, 0);
        settleReconnect(new Error('reconnect callback failed'));
        await new Promise(resolve => setTimeout(resolve, 0));
      } finally {
        if (allSettled) Object.defineProperty(Promise, 'allSettled', allSettled);
      }

      // The method is re-sent with the same id...
      testGotMessage(test, stream, methodMessage);
      test.length(stream.sent, 0);

      // ...and completes on the new (not resumed) session.
      await stream.receive({ msg: 'connected', session: Random.id() });
      await stream.receive({ msg: 'result', id: methodMessage.id, result: 'foo' });
      await stream.receive({ msg: 'updated', methods: [methodMessage.id] });
      test.equal(result, 'foo');
    }
  );
}

addReconnectTests('livedata stub - reconnect double wait method', async function (
  test,
  setOnReconnect
) {
  const stream = new StubStream();
  const conn = newConnection(stream);
  await startAndConnect(test, stream);

  const output = [];
  setOnReconnect(conn, function () {
    conn.apply('reconnectMethod', [], { wait: true }, function (err, result) {
      output.push('reconnect');
    });
  });

  conn.apply('halfwayMethod', [], { wait: true }, function (err, result) {
    output.push('halfway');
  });

  test.equal(output, []);
  return
  // Method sent.
  const halfwayId = testGotMessage(test, stream, {
    msg: 'method',
    method: 'halfwayMethod',
    params: [],
    id: '*'
  }).id;
  test.equal(stream.sent.length, 0);

  // Get the result. This means it will not be resent.
  await stream.receive({ msg: 'result', id: halfwayId, result: 'bla' });
  // Callback not called.
  test.equal(output, []);

  // Reset stream. halfwayMethod does NOT get resent, but reconnectMethod does!
  // Reconnect quiescence happens when reconnectMethod is done.
  await stream.reset();
  testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
  const reconnectId = testGotMessage(test, stream, {
    msg: 'method',
    method: 'reconnectMethod',
    params: [],
    id: '*'
  }).id;
  test.length(stream.sent, 0);
  // Still holding out hope for session resumption, so no callbacks yet.
  test.equal(output, []);

  // Receive 'connected', but reconnect quiescence is blocking on
  // reconnectMethod.
  await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });
  test.equal(output, []);

  // Data-done for reconnectMethod. This gets us to reconnect quiescence, so
  // halfwayMethod's callback fires. reconnectMethod's is still waiting on its
  // result.
  await stream.receive({ msg: 'updated', methods: [reconnectId] });
  test.equal(output.shift(), 'halfway');
  test.equal(output, []);

  // Get result of reconnectMethod. Its callback fires.
  await stream.receive({ msg: 'result', id: reconnectId, result: 'foo' });
  test.equal(output.shift(), 'reconnect');
  test.equal(output, []);

  // Call another method. It should be delivered immediately. This is a
  // regression test for a case where it never got delivered because there was
  // an empty block in _outstandingMethodBlocks blocking it from being sent.
  conn.call('lastMethod', identity);
  testGotMessage(test, stream, {
    msg: 'method',
    method: 'lastMethod',
    params: [],
    id: '*'
  });
});

Tinytest.addAsync('livedata stub - subscribe errors', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // subscribe
  let onReadyFired = false;
  let subErrorInStopped = null;
  let subErrorInError = null;

  conn.subscribe('unknownSub', {
    onReady: function () {
      onReadyFired = true;
    },

    // We now have two ways to get the error from a subscription:
    // 1. onStop, which is called no matter what when the subscription is
    //    stopped (a lifecycle callback)
    // 2. onError, which is deprecated and is called only if there is an
    //    error
    onStop: function (error) {
      subErrorInStopped = error;
    },
    onError: function (error) {
      subErrorInError = error;
    }
  });

  test.isFalse(onReadyFired);
  test.equal(subErrorInStopped, null);

  // XXX COMPAT WITH 1.0.3.1 #errorCallback
  test.equal(subErrorInError, null);

  let subMessage = JSON.parse(stream.sent.shift());
  test.equal(subMessage, {
    msg: 'sub',
    name: 'unknownSub',
    params: [],
    id: subMessage.id
  });

  // Reject the sub.
  await stream.receive({
    msg: 'nosub',
    id: subMessage.id,
    error: new Meteor.Error(404, 'Subscription not found')
  });
  test.isFalse(onReadyFired);

  // Check the error passed to the stopped callback was correct
  test.instanceOf(subErrorInStopped, Meteor.Error);
  test.equal(subErrorInStopped.error, 404);
  test.equal(subErrorInStopped.reason, 'Subscription not found');

  // Check the error passed to the error callback was correct
  // XXX COMPAT WITH 1.0.3.1 #errorCallback
  test.instanceOf(subErrorInError, Meteor.Error);
  test.equal(subErrorInError.error, 404);
  test.equal(subErrorInError.reason, 'Subscription not found');

  // stream reset: reconnect!
  await stream.reset();
  // We send a connect.
  testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
  // We should NOT re-sub to the sub, because we processed the error.
  test.length(stream.sent, 0);
  test.isFalse(onReadyFired);
});

Tinytest.addAsync('livedata stub - subscribe stop', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // subscribe
  let onReadyFired = false;
  let onStopFired = false;
  let subErrorInStopped = null;

  const sub = conn.subscribe('my_data', {
    onStop: function (error) {
      onStopFired = true;
      subErrorInStopped = error;
    }
  });

  test.equal(subErrorInStopped, null);

  sub.stop();

  test.isTrue(onStopFired);
  test.equal(subErrorInStopped, undefined);
});

if (Meteor.isClient) {
  Tinytest.addAsync('livedata stub - stubs before connected', async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    const collName = Random.id();
    const coll = new Mongo.Collection(collName, { connection: conn });

    // Start and send "connect", but DON'T get 'connected' quite yet.
    await stream.reset(); // initial connection start.

    testGotMessage(test, stream, makeConnectMessage());
    test.length(stream.sent, 0);

    // Insert a document. The stub updates "conn" directly.
    await coll.insertAsync({ _id: 'foo', bar: 42 }).stubPromise;
    test.equal(await coll.find().countAsync(), 1);
    test.equal(await coll.findOneAsync(), { _id: 'foo', bar: 42 });
    // It also sends the method message.
    let methodMessage = JSON.parse(stream.sent.shift());
    test.isUndefined(methodMessage.randomSeed);
    test.equal(methodMessage, {
      msg: 'method',
      method: '/' + collName + '/insertAsync',
      params: [{ _id: 'foo', bar: 42 }],
      id: methodMessage.id
    });
    test.length(stream.sent, 0);

    // Now receive a connected message. This should not clear the
    // _documentsWrittenByStub state!
    await stream.receive({ msg: 'connected', session: SESSION_ID });
    test.length(stream.sent, 0);
    test.equal(await coll.find().countAsync(), 1);

    // Now receive the "updated" message for the method. This should revert the
    // insert.
    await stream.receive({ msg: 'updated', methods: [methodMessage.id] });
    test.length(stream.sent, 0);
    test.equal(await coll.find().countAsync(), 0);
  });
}

if (Meteor.isClient) {
  Tinytest.addAsync(
    'livedata stub - method call between reset and quiescence',
    async function (test) {
      const stream = new StubStream();
      const conn = newConnection(stream);

      await startAndConnect(test, stream);

      const collName = Random.id();
      const coll = new Mongo.Collection(collName, { connection: conn });

      conn.methods({
        update_value: async function () {
          await coll.updateAsync('aaa', { value: 222, tet: "dfsdfsdf" }).stubPromise;
        }
      });

      // Set up test subscription.
      const sub = conn.subscribe('test_data');
      let subMessage = JSON.parse(stream.sent.shift());
      test.equal(subMessage, {
        msg: 'sub',
        name: 'test_data',
        params: [],
        id: subMessage.id
      });
      test.length(stream.sent, 0);

      const subDocMessage = {
        msg: 'added',
        collection: collName,
        id: 'aaa',
        fields: { value: 111 }
      };

      const subReadyMessage = { msg: 'ready', subs: [subMessage.id] };

      await stream.receive(subDocMessage);
      await stream.receive(subReadyMessage);
      test.isTrue((await coll.findOneAsync('aaa')).value === 111);

      // Initiate reconnect.
      await stream.reset();
      testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
      testGotMessage(test, stream, subMessage);
      await stream.receive({ msg: 'connected', session: SESSION_ID + 1 });

      // Now in reconnect, can still see the document.
      test.isTrue((await coll.findOneAsync('aaa')).value === 111);

      await conn.applyAsync('update_value', []);

      // Observe the stub-written value.
      test.isTrue((await coll.findOneAsync('aaa')).value === 222);

      let methodMessage = JSON.parse(stream.sent.shift());
      test.equal(methodMessage, {
        msg: 'method',
        method: 'update_value',
        params: [],
        id: methodMessage.id
      });
      test.length(stream.sent, 0);

      await stream.receive(subDocMessage);
      await stream.receive(subReadyMessage);

      // By this point quiescence is reached and stores have been reset.

      // The stub-written value is still there.
      test.isTrue((await coll.findOneAsync('aaa')).value === 222);

      await stream.receive({
        msg: 'changed',
        collection: collName,
        id: 'aaa',
        fields: { value: 333 }
      });
      await stream.receive({ msg: 'updated', methods: [methodMessage.id] });
      await stream.receive({ msg: 'result', id: methodMessage.id, result: null });

      // Server wrote a different value, make sure it's visible now.
      test.isTrue((await coll.findOneAsync('aaa')).value === 333);
    }
  );

  Tinytest.addAsync('livedata stub - buffering and methods interaction', async function (
    test
  ) {
    const stream = new StubStream();
    const conn = newConnection(stream, {
      // A very high values so that all messages are effectively buffered.
      bufferedWritesInterval: 10000,
      bufferedWritesMaxAge: 10000
    });

    await startAndConnect(test, stream);

    const collName = Random.id();
    const coll = new Mongo.Collection(collName, { connection: conn });

    conn.methods({
      update_value: async function () {
        const value = (await coll.findOneAsync('aaa')).subscription;
        // Method should have access to the latest value of the collection.
        await coll.updateAsync('aaa', { $set: { method: value + 110 } }).stubPromise;
      }
    });

    // Set up test subscription.
    const sub = conn.subscribe('test_data');
    let subMessage = JSON.parse(stream.sent.shift());
    test.equal(subMessage, {
      msg: 'sub',
      name: 'test_data',
      params: [],
      id: subMessage.id
    });
    test.length(stream.sent, 0);

    const subDocMessage = {
      msg: 'added',
      collection: collName,
      id: 'aaa',
      fields: { subscription: 111 }
    };

    const subReadyMessage = { msg: 'ready', subs: [subMessage.id] };

    await stream.receive(subDocMessage);
    await stream.receive(subReadyMessage);
    test.equal((await coll.findOneAsync('aaa')).subscription, 111);

    const subDocChangeMessage = {
      msg: 'changed',
      collection: collName,
      id: 'aaa',
      fields: { subscription: 112 }
    };

    await stream.receive(subDocChangeMessage);
    // Still 111 because buffer has not been flushed.
    test.equal((await coll.findOneAsync('aaa')).subscription, 111);

    // Call updates the stub.
    await conn.applyAsync('update_value', []);

    // Observe the stub-written value.
    test.equal((await coll.findOneAsync('aaa')).method, 222);
    // subscription field is updated to the latest value
    // because of the method call.
    test.equal((await coll.findOneAsync('aaa')).subscription, 112);

    let methodMessage = JSON.parse(stream.sent.shift());
    test.equal(methodMessage, {
      msg: 'method',
      method: 'update_value',
      params: [],
      id: methodMessage.id
    });
    test.length(stream.sent, 0);

    // "Server-side" change from the method arrives and method returns.
    // With potentially fixed value for method field, if stub didn't
    // use 112 as the subscription field value.
    await stream.receive({
      msg: 'changed',
      collection: collName,
      id: 'aaa',
      fields: { method: 222 }
    });
    await stream.receive({ msg: 'updated', methods: [methodMessage.id] });
    await stream.receive({ msg: 'result', id: methodMessage.id, result: null });

    test.equal((await coll.findOneAsync('aaa')).method, 222);
    test.equal((await coll.findOneAsync('aaa')).subscription, 112);

    // Buffer should already be flushed because of a non-update message.
    // And after a flush we really want subscription field to be 112.
    await conn._flushBufferedWrites();
    test.equal((await coll.findOneAsync('aaa')).method, 222);
    test.equal((await coll.findOneAsync('aaa')).subscription, 112);
  });

  Tinytest.addAsync(
    "livedata connection - make sure the sub and unsub run in the correct order",
    async function (test, onComplete) {
      const stream = new StubStream();
      // Make sure to disable this flag so the subscribe and unsubscribe are queued
      stream._neverQueued = false;
      const conn = newConnection(stream);

      const sub = conn.subscribe("test_data");

      // the subscribe message is still in the queue
      test.isFalse(conn._readyToMigrate());
      test.length(stream.sent, 0);

      // unsubscribe
      sub.stop();

      // the queue still holds the data and no message arrived yet
      test.isFalse(conn._readyToMigrate());
      test.length(stream.sent, 0);

      // waits until the queue is empty
      await waitUntil(conn._readyToMigrate);

      // the first message is the sub message
      let subMessage = JSON.parse(stream.sent.shift());
      test.equal(subMessage, {
        msg: "sub",
        name: "test_data",
        params: [],
        id: subMessage.id,
      });
      test.length(stream.sent, 1);

      // the second message is the unsub
      subMessage = JSON.parse(stream.sent.shift());
      test.equal(subMessage, { msg: "unsub", id: subMessage.id });
      test.length(stream.sent, 0);
    }
  );
}

if (Meteor.isClient) {
  Tinytest.addAsync(
    'livedata connection - onReconnect awaits async callbacks before sending outstanding methods',
    async function (test) {
      const stream = new StubStream();
      const conn = newConnection(stream);
      await startAndConnect(test, stream);
      conn.methods({ do_something: function (x) { } });

      // Queue a method before reconnect
      conn.apply('do_something', ['original'], identity);
      testGotMessage(test, stream, {
        msg: 'method', method: 'do_something', params: ['original'], id: '*'
      });

      let outstandingMethodsSentDuringCallback = null;
      const stopper = DDP.onReconnect(async (reconnectingConn) => {
        if (reconnectingConn !== conn) return;
        await new Promise(r => setTimeout(r, 10));
        // Snapshot: were outstanding methods re-sent before this callback finished?
        outstandingMethodsSentDuringCallback = stream.sent
          .filter(msg => { const p = JSON.parse(msg); return p.msg === 'method'; });
      });

      stream.sent = [];
      await stream.reset();
      testGotMessage(test, stream, makeConnectMessage(conn._lastSessionId, conn._receivedCount));

      await new Promise(r => setTimeout(r, 50)); // let async callback finish

      test.isNotNull(outstandingMethodsSentDuringCallback);
      // BUG: methods re-sent synchronously before async callback completed
      // FIX: methods deferred until all callbacks complete → empty during callback
      test.equal(outstandingMethodsSentDuringCallback.length, 0,
        'Outstanding methods should not be re-sent before async reconnect callbacks complete');
      test.isTrue(stream.sent.some(msg => {
        const parsed = JSON.parse(msg);
        return parsed.msg === 'method' && parsed.method === 'do_something';
      }), 'Outstanding methods should be re-sent after async reconnect callbacks settle');
      stopper.stop();
    }
  );

  Tinytest.addAsync(
    'livedata connection - onReconnect still sends outstanding methods after rejected callbacks',
    async function (test) {
      const stream = new StubStream();
      const conn = newConnection(stream);
      await startAndConnect(test, stream);
      conn.methods({ do_something: function (x) { } });

      conn.apply('do_something', ['original'], identity);
      testGotMessage(test, stream, {
        msg: 'method', method: 'do_something', params: ['original'], id: '*'
      });

      conn.onReconnect = () => {
        throw new Error('Expected reconnect failure');
      };

      const stopper = DDP.onReconnect(async (reconnectingConn) => {
        if (reconnectingConn !== conn) return;
        await new Promise(r => setTimeout(r, 10));
        throw new Error('Expected async reconnect failure');
      });

      stream.sent = [];
      await stream.reset();
      testGotMessage(test, stream, makeConnectMessage(conn._lastSessionId, conn._receivedCount));

      await new Promise(r => setTimeout(r, 50));

      test.isTrue(stream.sent.some(msg => {
        const parsed = JSON.parse(msg);
        return parsed.msg === 'method' &&
          parsed.method === 'do_something' &&
          parsed.params[0] === 'original';
      }), 'Outstanding methods should still be re-sent after reconnect hook failures');

      stopper.stop();
      conn.onReconnect = null;
    }
  );

}

// ============================================================================
// DDP Session Resumption Tests (Client-side)
// ============================================================================

Tinytest.addAsync('livedata connection - receivedCount tracking', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  // Initially receivedCount should be 0
  test.equal(conn._receivedCount, 0);

  await startAndConnect(test, stream);

  // After receiving 'connected', receivedCount should be 1
  // (the 'connected' message itself is counted)
  test.equal(conn._receivedCount, 1);

  // Receive some data messages
  await stream.receive({ msg: 'added', collection: 'test', id: '1', fields: { a: 1 } });
  test.equal(conn._receivedCount, 2);

  await stream.receive({ msg: 'added', collection: 'test', id: '2', fields: { b: 2 } });
  test.equal(conn._receivedCount, 3);

  // Ping/pong should NOT increment receivedCount
  await stream.receive({ msg: 'ping', id: 'ping1' });
  test.equal(conn._receivedCount, 3, "ping should not increment receivedCount");

  await stream.receive({ msg: 'pong', id: 'pong1' });
  test.equal(conn._receivedCount, 3, "pong should not increment receivedCount");

  // More data messages should continue incrementing
  await stream.receive({ msg: 'changed', collection: 'test', id: '1', fields: { a: 2 } });
  test.equal(conn._receivedCount, 4);
});

Tinytest.addAsync('livedata connection - receivedCount sent on reconnect', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // Receive some messages to build up receivedCount
  await stream.receive({ msg: 'added', collection: 'test', id: '1', fields: {} });
  await stream.receive({ msg: 'added', collection: 'test', id: '2', fields: {} });
  await stream.receive({ msg: 'ready', subs: ['sub1'] });

  const expectedReceivedCount = conn._receivedCount;
  test.equal(expectedReceivedCount, 4); // connected + 3 messages

  // Simulate disconnect and reconnect
  await stream.reset();

  // The connect message should include the receivedCount
  const connectMsg = JSON.parse(stream.sent.shift());
  test.equal(connectMsg.msg, 'connect');
  test.equal(connectMsg.session, SESSION_ID);
  test.equal(connectMsg.receivedCount, expectedReceivedCount,
    "Connect message should include receivedCount for session resumption");
});

Tinytest.addAsync('livedata connection - receivedCount reset on new session', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // Build up some receivedCount
  await stream.receive({ msg: 'added', collection: 'test', id: '1', fields: {} });
  await stream.receive({ msg: 'added', collection: 'test', id: '2', fields: {} });
  test.equal(conn._receivedCount, 3);

  // Simulate reconnect
  await stream.reset();
  stream.sent.shift(); // consume connect message

  // Server responds with a DIFFERENT session (new session, not resumed)
  const newSessionId = SESSION_ID + '_new';
  await stream.receive({ msg: 'connected', session: newSessionId });

  // receivedCount should be reset to 1 (counting the new connected message)
  test.equal(conn._receivedCount, 1,
    "receivedCount should be reset to 1 when getting a new session");
  test.equal(conn._lastSessionId, newSessionId);
});

Tinytest.addAsync('livedata connection - receivedCount preserved on session resume', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // Build up some receivedCount
  await stream.receive({ msg: 'added', collection: 'test', id: '1', fields: {} });
  await stream.receive({ msg: 'added', collection: 'test', id: '2', fields: {} });
  const countBeforeDisconnect = conn._receivedCount;
  test.equal(countBeforeDisconnect, 3);

  // Simulate reconnect
  await stream.reset();
  stream.sent.shift(); // consume connect message

  // Server responds with the SAME session (resumed)
  await stream.receive({ msg: 'connected', session: SESSION_ID });

  // receivedCount should continue from where it was (plus the connected message)
  test.equal(conn._receivedCount, countBeforeDisconnect + 1,
    "receivedCount should continue incrementing on session resume");
  test.equal(conn._lastSessionId, SESSION_ID);
});

Tinytest.addAsync('livedata connection - disconnect sends disconnect message', async function (test) {
  const stream = new StubStream();
  const conn = newConnection(stream);

  await startAndConnect(test, stream);

  // Clear any pending messages
  stream.sent.length = 0;

  // Call disconnect
  conn.disconnect();

  // Should have sent a disconnect message
  test.isTrue(stream.sent.length > 0, "Should have sent at least one message");
  const disconnectMsg = JSON.parse(stream.sent.shift());
  test.equal(disconnectMsg.msg, 'disconnect',
    "disconnect() should send a disconnect message to the server");
});

Tinytest.addAsync(
  'livedata connection - store beginUpdate receives the real batch size',
  async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    // Register a store that records every beginUpdate call. Stores receive
    // batchSize > 1 (or reset) as the signal to pause observers, so a
    // batchSize that is always 0 silently disables flicker prevention.
    const beginUpdateCalls = [];
    const storeApi = {
      beginUpdate(batchSize, reset) {
        beginUpdateCalls.push({ batchSize: batchSize, reset: reset });
      },
      update() {},
      endUpdate() {},
      saveOriginals() {},
      retrieveOriginals() {}
    };
    if (Meteor.isServer) {
      await conn.registerStoreServer('batch-test', storeApi);
    } else {
      conn.registerStoreClient('batch-test', storeApi);
    }

    // Three buffered writes for the store...
    await stream.receive({ msg: 'added', collection: 'batch-test', id: '1', fields: { a: 1 } });
    await stream.receive({ msg: 'added', collection: 'batch-test', id: '2', fields: { a: 2 } });
    await stream.receive({ msg: 'added', collection: 'batch-test', id: '3', fields: { a: 3 } });
    // ...then a non-write message, which forces an immediate flush.
    await stream.receive({ msg: 'ready', subs: [] });

    // However the flush batched the messages, the batch sizes reported to
    // beginUpdate must account for all three writes.
    const total = beginUpdateCalls.reduce(
      (sum, call) => sum + call.batchSize,
      0
    );
    test.equal(total, 3);
  }
);

Tinytest.addAsync(
  'livedata connection - malformed frames are discarded without crashing',
  async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    // parseDDP returns null both for invalid JSON and for valid JSON that
    // is not an object. Neither may throw out of the message handler.
    await stream.receive('this is not json');
    await stream.receive('"a bare string"');
    await stream.receive('42');

    // The connection still processes real messages afterwards.
    let callbackFired = false;
    conn.call('stillAlive', function () {
      callbackFired = true;
    });
    const message = testGotMessage(test, stream, {
      msg: 'method', method: 'stillAlive', params: [], id: '*'
    });
    await stream.receive({ msg: 'result', id: message.id, result: 'ok' });
    await stream.receive({ msg: 'updated', methods: [message.id] });
    test.isTrue(callbackFired);
  }
);

// XXX also test:
// - restart on update flag
// - on_update event
// - reloading when the app changes, including session migration

Tinytest.addAsync(
  'livedata connection - replaced stop callback fires on local stop',
  async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    let firstStopCalls = 0;
    let secondStopCalls = 0;

    // Initial subscribe, as an autorun's first run would do.
    const sub = conn.subscribe('replace-stop-test', {
      onStop() {
        firstStopCalls++;
      }
    });
    testGotMessage(test, stream, {
      msg: 'sub', id: '*', name: 'replace-stop-test', params: []
    });

    // Simulate the autorun rerun reuse path: the record is marked inactive
    // and a matching subscribe reactivates it, replacing its callbacks.
    conn._subscriptions[sub.subscriptionId].inactive = true;
    conn.subscribe('replace-stop-test', {
      onStop() {
        secondStopCalls++;
      }
    });
    test.length(stream.sent, 0); // record reused — no second 'sub' message

    // A local stop must fire the record's CURRENT callback, exactly like
    // the server-initiated stop path (nosub) does — not the callback
    // captured when the record was first created.
    sub.stop();
    test.equal(secondStopCalls, 1);
    test.equal(firstStopCalls, 0);
  }
);

Tinytest.add(
  'livedata connection - close() stops tracking the connection',
  function (test) {
    // Precondition: every already-tracked connection is fully ready, so
    // this test's connection is the only thing that can flip the answer.
    test.isTrue(DDP._allSubscriptionsReady(),
      'previous test connections must not leave pending subscriptions');

    // DDP.connect registers in the allConnections registry (the object
    // form of `url` is the standard test-stream hook).
    const stream = new StubStream();
    const conn = DDP.connect(stream);

    // A subscription that never becomes ready makes this connection the
    // one blocking _allSubscriptionsReady.
    conn.subscribe('never-ready-tracking-test');
    test.isFalse(DDP._allSubscriptionsReady());

    // Closing the connection must deregister it — a closed connection can
    // never become ready and would otherwise be consulted forever.
    conn.close();
    test.isTrue(DDP._allSubscriptionsReady(),
      'closing must remove this connection from subscription readiness tracking');
  }
);

Tinytest.addAsync(
  'livedata connection - unsub while disconnected is delivered after reconnect',
  async function (test) {
    const stream = new StubStream();
    const conn = newConnection(stream);

    await startAndConnect(test, stream);

    const sub = conn.subscribe('queued-unsub-test');
    const subMessage = testGotMessage(test, stream, {
      msg: 'sub', id: '*', name: 'queued-unsub-test', params: []
    });

    // Stop the subscription while the stream is not connected. The stream
    // drops data sent in this state, and the registry record is removed, so
    // nothing would ever re-send the unsub — it must be queued.
    stream.setStatus('waiting');
    sub.stop();
    test.length(stream.sent, 0);

    // On reconnect the queued unsub goes out, after the connect message
    // (and after any still-registered subscriptions would be re-sent).
    stream.setStatus('connected');
    await stream.reset();
    testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
    testGotMessage(test, stream, { msg: 'unsub', id: subMessage.id });
    test.length(stream.sent, 0);
  }
);


if (Meteor.isClient) {
  // Use real stubs and the registered Mongo store to establish pending writes.
  const withDuplicateAddConnection = async (test, run) => {
    const stream = new StubStream();
    const conn = newConnection(stream);
    const name = `duplicate-add-${Random.id()}`;
    const coll = new Mongo.Collection(name, { connection: conn });
    try {
      await coll._settingUpReplicationPromise;
      await startAndConnect(test, stream);
      await run({ stream, conn, coll, name });
    } finally {
      conn.close();
      coll._collection.remove({});
      Mongo._collections.delete(name);
    }
  };

  for (const scenario of ['partial', 'two writers', 'fieldless', 'empty']) {
    Tinytest.addAsync(`livedata stub - duplicate added - ${scenario}`, async test => {
      await withDuplicateAddConnection(test, async ({ stream, conn, coll, name }) => {
        const initial = { _id: 'record', label: 'initial', count: 0, preserved: 'keep' };
        await stream.receive({
          msg: 'added', collection: name, id: 'record',
          fields: { label: 'initial', count: 0, preserved: 'keep' },
        });
        conn.methods({
          async edit(count) {
            await coll.updateAsync('record', { $set: { count } }).stubPromise;
          },
        });
        const completed = [];
        const edit = async count => {
          await conn.applyAsync('edit', [count], {}, (error, result) => {
            test.isUndefined(error);
            completed.push(result);
          });
          return testGotMessage(test, stream, {
            msg: 'method', method: 'edit', params: [count], id: '*',
          }).id;
        };
        const first = await edit(10);
        const second = scenario === 'two writers' ? await edit(11) : null;
        const optimistic = { ...initial, count: second ? 11 : 10 };
        test.equal(coll.findOne('record'), optimistic);
        test.equal(conn._getServerDoc(name, 'record').document, initial);

        const partial = scenario === 'partial' || scenario === 'two writers';
        const addition = { msg: 'added', collection: name, id: 'record' };
        if (partial) addition.fields = { label: 'replayed', count: 0 };
        if (scenario === 'empty') addition.fields = {};
        await stream.receive(addition);
        test.equal(coll.findOne('record'), optimistic);
        test.equal(conn._getServerDoc(name, 'record').document,
          { ...initial, label: partial ? 'replayed' : 'initial' });

        await stream.receive({ msg: 'result', id: first, result: 'first' });
        test.equal(completed, []);
        if (second) {
          await stream.receive({ msg: 'updated', methods: [first] });
          test.equal(completed, []);
          test.equal(coll.findOne('record'), optimistic);
          test.equal(Object.keys(conn._getServerDoc(name, 'record').writtenByStubs), [second]);
          await stream.receive({ msg: 'result', id: second, result: 'second' });
        }
        await stream.receive({
          msg: 'changed', collection: name, id: 'record', fields: { count: 20 },
        });
        test.equal(coll.findOne('record'), optimistic);
        test.equal(completed, []);
        await stream.receive({ msg: 'updated', methods: [second || first] });
        test.equal(coll.findOne('record'), {
          ...initial, label: partial ? 'replayed' : 'initial', count: 20,
        });
        test.equal(completed, second ? ['first', 'second'] : ['first']);
        test.isNull(conn._getServerDoc(name, 'record'));
      });
    });
  }

  Tinytest.addAsync('livedata stub - duplicate added - reconnect replaces snapshot', async test => {
    await withDuplicateAddConnection(test, async ({ stream, conn, coll, name }) => {
      const subscription = conn.subscribe('records');
      const subMessage = testGotMessage(test, stream, {
        msg: 'sub', name: 'records', params: [], id: '*',
      });
      try {
        await stream.receive({
          msg: 'added', collection: name, id: 'record',
          fields: { label: 'initial', count: 0, stale: true },
        });
        await stream.receive({ msg: 'ready', subs: [subMessage.id] });
        await stream.reset();
        testGotMessage(test, stream, makeConnectMessage(SESSION_ID, conn._receivedCount));
        testGotMessage(test, stream, subMessage);
        await stream.receive({ msg: 'connected', session: 'new-session' });
        conn.methods({
          async edit() {
            await coll.updateAsync('record', { $set: { count: 10 } }).stubPromise;
          },
        });
        const completed = [];
        await conn.applyAsync('edit', [], {}, (error, result) => {
          test.isUndefined(error);
          completed.push(result);
        });
        const method = testGotMessage(test, stream, {
          msg: 'method', method: 'edit', params: [], id: '*',
        });
        await stream.receive({
          msg: 'added', collection: name, id: 'record',
          fields: { label: 'fresh', count: 20 },
        });
        await stream.receive({ msg: 'ready', subs: [subMessage.id] });
        test.equal(coll.findOne('record'), {
          _id: 'record', label: 'initial', count: 10, stale: true,
        });
        test.equal(conn._getServerDoc(name, 'record').document, {
          _id: 'record', label: 'fresh', count: 20,
        });
        await stream.receive({ msg: 'result', id: method.id, result: 'done' });
        test.equal(completed, []);
        await stream.receive({ msg: 'updated', methods: [method.id] });
        test.equal(coll.findOne('record'), { _id: 'record', label: 'fresh', count: 20 });
        test.equal(completed, ['done']);
        test.isNull(conn._getServerDoc(name, 'record'));
      } finally {
        subscription.stop();
      }
    });
  });

  Tinytest.addAsync('livedata stub - duplicate added - ordinary insertion', async test => {
    await withDuplicateAddConnection(test, async ({ stream, conn, coll, name }) => {
      await stream.receive({
        msg: 'added', collection: name, id: 'record', fields: { label: 'new' },
      });
      test.equal(coll.findOne('record'), { _id: 'record', label: 'new' });
      test.isNull(conn._getServerDoc(name, 'record'));
    });
  });

  Tinytest.addAsync('livedata stub - duplicate added - inserting stub', async test => {
    await withDuplicateAddConnection(test, async ({ stream, conn, coll, name }) => {
      conn.methods({
        async insert() {
          await coll.insertAsync({ _id: 'record', label: 'optimistic' }).stubPromise;
        },
      });
      const completed = [];
      await conn.applyAsync('insert', [], {}, (error, result) => {
        test.isUndefined(error);
        completed.push(result);
      });
      const method = testGotMessage(test, stream, {
        msg: 'method', method: 'insert', params: [], id: '*',
      });
      test.isUndefined(conn._getServerDoc(name, 'record').document);
      await stream.receive({
        msg: 'added', collection: name, id: 'record', fields: { label: 'server' },
      });
      test.equal(coll.findOne('record'), { _id: 'record', label: 'optimistic' });
      test.equal(conn._getServerDoc(name, 'record').document, { _id: 'record', label: 'server' });
      await stream.receive({ msg: 'result', id: method.id, result: 'inserted' });
      test.equal(completed, []);
      await stream.receive({ msg: 'updated', methods: [method.id] });
      test.equal(coll.findOne('record'), { _id: 'record', label: 'server' });
      test.equal(completed, ['inserted']);
      test.isNull(conn._getServerDoc(name, 'record'));
    });
  });
}
