
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// connectionId -> callback
var onSubscription = {};

Meteor.publish('livedata_server_test_sub_async', async function(connectionId) {
  await Meteor._sleepForMs(50);
  var callback = onSubscription[connectionId];
  if (callback) callback(this);
  this.stop();
});

Meteor.publish('livedata_server_test_sub_context_async', async function(
  connectionId,
  userId
) {
  await Meteor._sleepForMs(50);
  var callback = onSubscription[connectionId];
  var methodInvocation = DDP._CurrentMethodInvocation.get();
  var publicationInvocation = DDP._CurrentPublicationInvocation.get();

// console.log('methodInvocation', methodInvocation);
// console.log('publicationInvocation', !!publicationInvocation);
  // Check the publish function's environment variables and context.
  if (callback) {
    callback.call(this, methodInvocation, publicationInvocation);
  }

  // Check that onStop callback is have the same context as the publish function
  // and that it runs with the same environment variables as this publish function.
  this.onStop(function() {
    var onStopMethodInvocation = DDP._CurrentMethodInvocation.get();
    var onStopPublicationInvocation = DDP._CurrentPublicationInvocation.get();

    callback.call(
      this,
      onStopMethodInvocation,
      onStopPublicationInvocation,
      true
    );
  });

  if (this.userId) {
    this.stop();
  } else {
    this.ready();
    await Meteor.callAsync('livedata_server_test_setuserid', userId);
  }
});

Tinytest.addAsync(
  'livedata server - connection in async publish function',
  function(test, onComplete) {
    makeTestConnection(test, function(clientConn, serverConn) {
      onSubscription[serverConn.id] = function(subscription) {
        delete onSubscription[serverConn.id];
        test.equal(subscription.connection.id, serverConn.id);
        clientConn.close();
        onComplete();
      };
      clientConn.subscribe('livedata_server_test_sub_async', serverConn.id);
    });
  }
);

Tinytest.addAsync(
  'livedata server - verify context in async publish function',
  function(test, onComplete) {
    makeTestConnection(test, function(clientConn, serverConn) {
      var userId = 'someUserId';
      onSubscription[serverConn.id] = function(
        methodInvocation,
        publicationInvocation,
        fromOnStop
      ) {
        // DDP._CurrentMethodInvocation should be undefined in a publish function
        test.isUndefined(methodInvocation, 'Should have been undefined');
        // DDP._CurrentPublicationInvocation should be set in a publish function
        test.isNotUndefined(publicationInvocation, 'Should have been defined');
        if (this.userId === userId && fromOnStop) {
          delete onSubscription[serverConn.id];
          clientConn.close();
          onComplete();
        }
      };
      clientConn.subscribe(
        'livedata_server_test_sub_context_async',
        serverConn.id,
        userId
      );
    });
  }
);

let onSubscriptions = {};

Meteor.publish({
  async publicationObjectAsync() {
    await Meteor._sleepForMs(50);
    let callback = onSubscriptions;
    if (callback) callback("publicationObjectAsync");
    this.stop();
  },
});

Meteor.publish({
  publication_object_async: async function() {
    await Meteor._sleepForMs(50);
    let callback = onSubscriptions;
    if (callback) callback("publication_object_async");
    this.stop();
  },
});

Meteor.publish('publication_compatibility_async', async function() {
  await Meteor._sleepForMs(50);
  let callback = onSubscriptions;
  if (callback) callback("publication_compatibility_async");
  this.stop();
});

Tinytest.addAsync('livedata server - async publish object', function(
  test,
  onComplete
) {
  makeTestConnection(test, function(clientConn, serverConn) {
    let testsLength = 0;

    onSubscriptions = function(subscription) {
      // for debugging
      // console.log('subscription is ok:', subscription) 
      testsLength++;
      if (testsLength === 3) {
        onSubscriptions = null;
        clientConn.close();
        onComplete();
      }
    };
    clientConn.subscribe('publicationObjectAsync');
    clientConn.subscribe('publication_object_async');
    clientConn.subscribe('publication_compatibility_async');
  });
});
const collection = new Mongo.Collection('names');

async function getAllNames(shouldThrow = false) {
  const count = await collection.rawCollection().count();
  if (shouldThrow) {
    throw new Meteor.Error('Expected error');
  }
  if (count <= 0) {
    await collection.insertAsync({ name: 'async' });
  }
}
Meteor.publish('asyncPublishCursor', async function() {
  await getAllNames();
  return collection.find();
});

Tinytest.addAsync('livedata server - async publish cursor', function(
  test,
  onComplete
) {
  makeTestConnection(test, (clientConn, serverConn) => {
    const remoteCollection = new Mongo.Collection('names', {
      connection: clientConn,
    });
    clientConn.subscribe('asyncPublishCursor', async () => {
      // Wait for data to arrive - the subscription is ready but data may still be in transit
      // This can happen when a previous test run was interrupted (page reload) and the
      // server is still processing the old session's grace period
      let attempts = 0;
      const maxAttempts = 50; // 5 seconds max wait
      const checkData = async () => {
        const actual = await remoteCollection.find().fetch();
        if (actual.length > 0) {
          test.equal(actual[0].name, 'async');
          onComplete();
        } else if (attempts++ < maxAttempts) {
          setTimeout(checkData, 100);
        } else {
          test.fail('Timed out waiting for data in async publish cursor test');
          onComplete();
        }
      };
      await checkData();
    });
  });
});

Meteor.publish('asyncPublishErrorCursor', async function() {
  await getAllNames(true);
  return collection.find();
});

Tinytest.addAsync('livedata server - async publish test error thrown', function(
  test,
  onComplete
) {
  makeTestConnection(test, (clientConn, serverConn) => {
    clientConn.subscribe('asyncPublishErrorCursor', {
      onStop: e => {
        test.equal(e.error, 'Expected error');
        onComplete();
      },
    });
  });
});

Tinytest.addAsync('livedata server - async publish result after stop', async function (test) {
  const { conn, messages, cleanup } = await captureConnectionMessages(test);
  const session = Meteor.server.sessions.get(conn._lastSessionId);
  try {
    for (const outcome of ['resolve', 'reject']) {
      const id = Random.id();
      let settle;
      let finished = false;
      let published = false;
      const run = session._startSubscription(function () {
        this.stop();
        return {
          then(resolve, reject) {
            settle = outcome === 'reject'
              ? () => reject(new Error('publication already stopped'))
              : () => resolve({ _publishCursor() { published = true; } });
          },
        };
      }, id).then(() => { finished = true; });

      // Let the handler return while its result is still pending.
      await new Promise(resolve => setImmediate(resolve));
      test.isTrue(finished, 'stopping releases the handler before its result settles');
      test.equal(typeof settle, 'function', 'DDP observes the stopped handler result');
      settle?.();
      await run;

      // The method reply arrives after any subscription messages on this connection.
      await conn.callAsync('livedata_server_test_invocation_name');
      test.equal(messages.filter(message => message.id === id), [{ msg: 'nosub', id }]);
      test.isFalse(published);
    }
  } finally {
    cleanup();
    conn.close();
  }
});

// A server-side Meteor.callAsync runs through Server.applyAsync, which must expose
// the method name on the current invocation, the same way the DDP method path does.
Meteor.methods({
  'livedata_server_test_invocation_name'() {
    return DDP._CurrentMethodInvocation.get()?.name;
  },
});

Tinytest.addAsync(
  'livedata server - server-side callAsync exposes the current invocation name',
  async function (test) {
    const name = await Meteor.callAsync('livedata_server_test_invocation_name');
    test.equal(name, 'livedata_server_test_invocation_name');
  }
);
