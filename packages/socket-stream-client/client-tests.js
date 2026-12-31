import { Meteor } from "meteor/meteor";
import { Tracker } from "meteor/tracker";
import { HTTP } from "meteor/http";
import { toSockjsUrl } from "./urls.js";
import { ClientStream } from "meteor/socket-stream-client";
import isEqual from "lodash.isequal";
import once from "lodash.once";

testAsyncMulti('stream - reconnect', [
  function(test, expect) {
    var callback = once(
      expect(function() {
        var status;
        status = Meteor.status();
        test.equal(status.status, 'connected');

        Meteor.reconnect();
        status = Meteor.status();
        test.equal(status.status, 'connected');

        Meteor.reconnect({ _force: true });
        status = Meteor.status();
        test.equal(status.status, 'waiting');
      })
    );

    if (Meteor.status().status !== 'connected')
      Meteor.connection._stream.on('reset', callback);
    else callback();
  }
]);

// Disconnecting and reconnecting transitions through the correct statuses.
testAsyncMulti('stream - basic disconnect', [
  function(test, expect) {
    var history = [];
    var stream = new ClientStream('/');
    var onTestComplete = expect(function(unexpectedHistory) {
      stream.disconnect();
      if (unexpectedHistory) {
        test.fail(
          'Unexpected status history: ' + JSON.stringify(unexpectedHistory)
        );
      }
    });

    Tracker.autorun(function() {
      var status = stream.status();

      if (history[history.length -1] !== status.status) {
        history.push(status.status);

        if (isEqual(history, ['connecting'])) {
          // do nothing; wait for the next state
        } else if (isEqual(history, ['connecting', 'connected'])) {
          stream.disconnect();
        } else if (isEqual(history, ['connecting', 'connected', 'offline'])) {
          stream.reconnect();
        } else if (
          isEqual(history, [
            'connecting',
            'connected',
            'offline',
            'connecting'
          ])
        ) {
          // do nothing; wait for the next state
        } else if (
          isEqual(history, [
            'connecting',
            'connected',
            'offline',
            'connecting',
            'connected'
          ])
        ) {
          onTestComplete();
        } else if (
          _.isEqual(history, [
            'connecting',
            'connected',
            'offline',
            'connecting',
            'connected',
            'offline',
          ])
        ) {
          // do nothing;
        } else {
          onTestComplete(history);
        }
      }
    });
  }
]);

// Remain offline if the online event is received while offline.
testAsyncMulti('stream - disconnect remains offline', [
  function(test, expect) {
    var history = [];
    var stream = new ClientStream('/');
    var onTestComplete = expect(function(unexpectedHistory) {
      stream.disconnect();
      if (unexpectedHistory) {
        test.fail(
          'Unexpected status history: ' + JSON.stringify(unexpectedHistory)
        );
      }
    });

    Tracker.autorun(function() {
      var status = stream.status();

      if (history[history.length - 1] !== status.status) {
        history.push(status.status);

        if (isEqual(history, ['connecting'])) {
          // do nothing; wait for the next status
        } else if (isEqual(history, ['connecting', 'connected'])) {
          stream.disconnect();
        } else if (isEqual(history, ['connecting', 'connected', 'offline'])) {
          stream._online();
          test.isTrue(status.status === 'offline');
          onTestComplete();
        } else {
          onTestComplete(history);
        }
      }
    });
  }
]);

Tinytest.add('stream - sockjs urls are computed correctly', function(test) {
  var testHasSockjsUrl = function(raw, expectedSockjsUrl) {
    var actual = toSockjsUrl(raw);
    if (expectedSockjsUrl instanceof RegExp)
      test.isTrue(actual.match(expectedSockjsUrl), actual);
    else test.equal(actual, expectedSockjsUrl);
  };

  testHasSockjsUrl(
    'http://subdomain.meteor.com/',
    'http://subdomain.meteor.com/sockjs'
  );
  testHasSockjsUrl(
    'http://subdomain.meteor.com',
    'http://subdomain.meteor.com/sockjs'
  );
  testHasSockjsUrl(
    'subdomain.meteor.com/',
    'http://subdomain.meteor.com/sockjs'
  );
  testHasSockjsUrl(
    'subdomain.meteor.com',
    'http://subdomain.meteor.com/sockjs'
  );
  testHasSockjsUrl('/', Meteor._relativeToSiteRootUrl('/sockjs'));

  testHasSockjsUrl('http://localhost:3000/', 'http://localhost:3000/sockjs');
  testHasSockjsUrl('http://localhost:3000', 'http://localhost:3000/sockjs');
  testHasSockjsUrl('localhost:3000', 'http://localhost:3000/sockjs');

  testHasSockjsUrl(
    'https://subdomain.meteor.com/',
    'https://subdomain.meteor.com/sockjs'
  );
  testHasSockjsUrl(
    'https://subdomain.meteor.com',
    'https://subdomain.meteor.com/sockjs'
  );

  testHasSockjsUrl(
    'ddp+sockjs://ddp--****-foo.meteor.com/sockjs',
    /^https:\/\/ddp--\d\d\d\d-foo\.meteor\.com\/sockjs$/
  );
  testHasSockjsUrl(
    'ddpi+sockjs://ddp--****-foo.meteor.com/sockjs',
    /^http:\/\/ddp--\d\d\d\d-foo\.meteor\.com\/sockjs$/
  );
});

testAsyncMulti('stream - /websocket is a websocket endpoint', [
  function(test, expect) {
    //
    // Verify that /websocket and /websocket/ don't return the main page
    //
    ['/websocket', '/websocket/'].forEach((path) => {
      HTTP.get(
        Meteor._relativeToSiteRootUrl(path),
        expect(function(error, result) {
          test.isNotNull(error);
          test.equal('Not a valid websocket request', result.content);
        })
      );
    });

    //
    // For sanity, also verify that /websockets and /websockets/ return
    // the main page
    //

    // Somewhat contorted but we can't call nested expects (XXX why?)
    var pageContent;
    var wrappedCallback = expect(function(error, result) {
      test.isNull(error);
      test.equal(pageContent, result.content);
    });

    HTTP.get(
      Meteor._relativeToSiteRootUrl('/'),
      expect(function(error, result) {
        test.isNull(error);
        pageContent = result.content;

        ['/websockets', '/websockets/'].forEach(function(path) {
          HTTP.get(Meteor._relativeToSiteRootUrl(path), wrappedCallback);
        });
      })
    );
  }
]);
// _cleanup runs both when tearing down a live socket and at the top of every
// (re)connection attempt. Only the former is a disconnection: firing the
// 'disconnect' event when there was no socket sent consumers a phantom event
// once per retry cycle (and diverged from the node implementation).
testAsyncMulti('stream - cleanup without a socket does not fire disconnect', [
  function(test, expect) {
    var stream = new ClientStream('/');
    var disconnectCount = 0;
    stream.on('disconnect', function() {
      disconnectCount++;
    });

    var done = expect(function() {});
    stream.on(
      'reset',
      once(function() {
        // Connected: a real disconnect closes the socket and fires once.
        stream.disconnect();
        test.equal(disconnectCount, 1);

        // A cleanup with no socket must not fire a phantom event.
        stream._cleanup();
        test.equal(disconnectCount, 1);
        done();
      })
    );
  }
]);

// The window 'online' handler calls reconnect() on any non-offline stream,
// including permanently failed ones. reconnect() must be a true no-op there:
// it used to decrement retryCount (compensating for a _retryNow that then
// refused to run), drifting the counter negative on every online event.
Tinytest.add(
  'stream - reconnect on a permanently disconnected stream is a no-op',
  function(test) {
    var stream = new ClientStream('/');
    stream.disconnect({ _permanent: true });
    test.equal(stream.status().status, 'failed');

    var before = stream.status().retryCount;
    stream.reconnect();
    stream.reconnect();

    test.equal(stream.status().retryCount, before);
    test.equal(stream.status().status, 'failed');
  }
);

// The 100s legacy watchdog detects missing SockJS heartbeat frames. Native
// WebSocket transports have no such frames, so arming it there guarantees a
// healthy-but-quiet connection (DDP heartbeats disabled) is killed after
// 100s of silence.
Tinytest.add(
  'stream - legacy heartbeat watchdog only arms on the sockjs transport',
  function(test) {
    let stream = new ClientStream('/');
    try {
      // Simulate a message arriving on a native-WebSocket stream.
      stream._transport = 'websocket';
      stream._heartbeat_received();
      test.isFalse(!!stream.heartbeatTimer);

      // The sockjs transport keeps its watchdog.
      stream._transport = 'sockjs';
      stream._heartbeat_received();
      test.isTrue(!!stream.heartbeatTimer);
    } finally {
      stream.disconnect();
    }
  }
);

// A reconnect replaces this.socket before the old socket's queued 'open' has
// fired. That stale 'open' used to mark the stream connected, so 'reset'
// called send() on the new, still-CONNECTING socket (InvalidStateError), and
// the new socket's own 'open' was then ignored as "already connected".
Tinytest.add(
  'stream - a stale open from a replaced socket is ignored',
  function(test) {
    class FakeWebSocket {
      constructor() {
        this.readyState = 0; // CONNECTING
        this.sent = [];
        FakeWebSocket.instances.push(this);
      }
      send(data) {
        if (this.readyState !== 1) {
          throw new Error('InvalidStateError: Still in CONNECTING state.');
        }
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }
    FakeWebSocket.instances = [];

    var realWebSocket = window.WebSocket;
    var realTransport = __meteor_runtime_config__.DDP_TRANSPORT;
    __meteor_runtime_config__.DDP_TRANSPORT = 'websocket';
    window.WebSocket = FakeWebSocket;

    var stream;
    try {
      stream = new ClientStream('/', { retry: false });
      stream.on('reset', function() {
        stream.send('connect');
      });

      var ws1 = FakeWebSocket.instances[0];
      var ws1Open = ws1.onopen;
      test.isTrue(stream.socket === ws1);

      // Reconnect while ws1 is still CONNECTING: ws1 is replaced by ws2.
      stream._launchConnection();
      var ws2 = FakeWebSocket.instances[1];
      test.isTrue(stream.socket === ws2);
      test.equal(ws1.readyState, 3);

      // ws1's late 'open' (through the detached handler and the original one)
      // must neither connect the stream nor send anything on ws2.
      ws1.onopen();
      ws1Open();
      test.isFalse(stream.status().connected);
      test.length(ws2.sent, 0);
      test.isTrue(stream.socket === ws2);

      // ws2's own 'open' connects the stream and 'reset' sends on ws2.
      ws2.readyState = 1;
      ws2.onopen();
      test.isTrue(stream.status().connected);
      test.equal(ws2.sent, ['connect']);

      // After disconnect(), the cleaned-up socket's 'open' is a no-op.
      var ws2Open = ws2.onopen;
      stream.disconnect();
      ws2.onopen();
      ws2Open();
      test.isFalse(stream.status().connected);
      test.equal(stream.status().status, 'offline');
      test.isNull(stream.socket);
      test.equal(ws2.sent, ['connect']);
    } finally {
      window.WebSocket = realWebSocket;
      __meteor_runtime_config__.DDP_TRANSPORT = realTransport;
      if (stream) stream.disconnect({ _permanent: true });
    }
  }
);

// When the server immediately drops the socket right after open (for example
// because a replayed message exceeds the server's frame limit), resetting
// retryCount on open defeated exponential backoff and caused an unbounded
// ~50/s reconnect loop. Keep retryCount across short-lived opens so Retry
// escalates backoff delays.
Tinytest.add(
  'stream - rapid open-then-close cycles retain retryCount for backoff',
  function(test) {
    class FakeWebSocket {
      constructor() {
        this.readyState = 0;
        FakeWebSocket.instances.push(this);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    FakeWebSocket.instances = [];

    const realWebSocket = window.WebSocket;
    const realTransport = __meteor_runtime_config__.DDP_TRANSPORT;
    __meteor_runtime_config__.DDP_TRANSPORT = 'websocket';
    window.WebSocket = FakeWebSocket;

    let stream;
    try {
      stream = new ClientStream('/', {
        retry: true,
        retryCountResetDelayMs: 10000,
      });

      const retryCountsSeen = [];
      const retryTimeoutsSeen = [];
      const origRetryLater = stream._retry.retryLater.bind(stream._retry);
      stream._retry.retryLater = function(count) {
        retryCountsSeen.push(count);
        const timeout = stream._retry._timeout(count);
        retryTimeoutsSeen.push(timeout);
        // Keep the timer unscheduled; the test drives retries synchronously.
        return timeout;
      };

      // Simulate 4 cycles where each socket opens, replays via 'reset', and is
      // immediately closed by the server before the stability window elapses.
      for (let i = 0; i < 4; i++) {
        const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
        ws.readyState = 1;
        ws.onopen();
        test.isTrue(stream.status().connected);
        test.equal(stream.status().retryCount, i);

        ws.readyState = 3;
        ws.onclose();
        test.isFalse(stream.status().connected);
        test.equal(stream.status().status, 'waiting');
        test.isNull(stream._retryCountResetTimer);

        if (i < 3) {
          stream._retryNow();
        }
      }

      test.equal(retryCountsSeen, [0, 1, 2, 3]);
      // Once retryCount reaches Retry's minCount (2), backoff exceeds minTimeout.
      test.isTrue(
        retryTimeoutsSeen[2] > stream._retry.minTimeout,
        `Expected backoff after minCount rapid disconnects, got ${retryTimeoutsSeen[2]}`
      );
      test.isTrue(
        retryTimeoutsSeen[3] > retryTimeoutsSeen[2],
        `Expected exponential backoff growth, got ${JSON.stringify(retryTimeoutsSeen)}`
      );

      // Restore original retryLater before disconnect cleanup.
      stream._retry.retryLater = origRetryLater;
    } finally {
      window.WebSocket = realWebSocket;
      __meteor_runtime_config__.DDP_TRANSPORT = realTransport;
      if (stream) stream.disconnect({ _permanent: true });
    }
  }
);

// Once a reconnected stream stays open past RETRY_COUNT_RESET_DELAY,
// retryCount resets back to 0 and notifies status listeners so a later
// disconnect reconnects without stale backoff.
Tinytest.addAsync(
  'stream - retryCount resets after staying connected past stability window',
  async function(test) {
    class FakeWebSocket {
      constructor() {
        this.readyState = 0;
        FakeWebSocket.instances.push(this);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    FakeWebSocket.instances = [];

    const realWebSocket = window.WebSocket;
    const realTransport = __meteor_runtime_config__.DDP_TRANSPORT;
    __meteor_runtime_config__.DDP_TRANSPORT = 'websocket';
    window.WebSocket = FakeWebSocket;

    let stream;
    try {
      stream = new ClientStream('/', {
        retry: true,
        retryCountResetDelayMs: 30,
      });

      // First attempt fails before opening, bumping retryCount to 1 on retry.
      stream._retry.retryLater = function() {
        return 10;
      };
      FakeWebSocket.instances[0].onclose();
      stream._retryNow();
      test.equal(stream.status().retryCount, 1);

      // Second attempt opens: retryCount stays 1 during the stability window.
      const ws2 = FakeWebSocket.instances[1];
      ws2.readyState = 1;
      ws2.onopen();
      test.isTrue(stream.status().connected);
      test.equal(stream.status().retryCount, 1);
      test.isNotNull(stream._retryCountResetTimer);

      // Wait past the stability window and confirm retryCount resets to 0.
      await new Promise(resolve => setTimeout(resolve, 60));
      test.isTrue(stream.status().connected);
      test.equal(stream.status().retryCount, 0);
      test.isNull(stream._retryCountResetTimer);
    } finally {
      window.WebSocket = realWebSocket;
      __meteor_runtime_config__.DDP_TRANSPORT = realTransport;
      if (stream) stream.disconnect({ _permanent: true });
    }
  }
);
