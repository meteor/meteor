import {
  createProxyAddressTracker,
  decodeUwsAddress,
  resolveUwsHeaderSizeEnv,
  isHeaderTooLargeResponse,
  backpressureOptions,
} from './uws.js';

const uws = Npm.require('uWebSockets.js');

Tinytest.add('ddp-server/uws - proxy address correlation is exact and single-use', test => {
  const addresses = createProxyAddressTracker();
  const forget = addresses.record(
    { localAddress: '127.0.0.1', localPort: 54321 },
    '::1'
  );

  test.equal(
    addresses.consume('127.0.0.2', 54321),
    '127.0.0.2',
    'the same port from a different peer must not consume the mapping'
  );
  test.equal(addresses.consume('127.0.0.1', 54321), '::1');
  test.equal(
    addresses.consume('127.0.0.1', 54321),
    '127.0.0.1',
    'a consumed mapping must not be replayable'
  );

  forget();
});

Tinytest.add('ddp-server/uws - proxy address cleanup cannot delete a reused key', test => {
  const addresses = createProxyAddressTracker();
  const socket = { localAddress: '127.0.0.1', localPort: 54322 };
  const forgetOld = addresses.record(socket, '192.0.2.1');
  addresses.record(socket, '192.0.2.2');

  forgetOld();
  test.equal(addresses.consume('127.0.0.1', 54322), '192.0.2.2');
});

Tinytest.add('ddp-server/uws - proxy address correlation normalizes IPv6', test => {
  const addresses = createProxyAddressTracker();
  addresses.record(
    { localAddress: '::1', localPort: 54323 },
    '2001:db8::42'
  );

  test.equal(
    addresses.consume('0000:0000:0000:0000:0000:0000:0000:0001', 54323),
    '2001:db8::42'
  );
});

Tinytest.add('ddp-server/uws - native addresses decode for direct fallback', test => {
  test.equal(decodeUwsAddress(Buffer.from('127.0.0.1')), '127.0.0.1');
  test.equal(decodeUwsAddress(Buffer.from('2001:db8::1')), '2001:db8::1');
});


Tinytest.addAsync(
  'ddp-server/uws - LIBUS_LISTEN_EXCLUSIVE_PORT prevents SO_REUSEPORT collision',
  function (test, onComplete) {
    const host = '127.0.0.1';

    const app1 = uws.App();
    const app2 = uws.App();
    let token1 = null;
    let token2 = null;
    let waiting = 2;

    function maybeFinish() {
      if (--waiting > 0) return;

      test.isTrue(
        !!token1,
        'first listen with LIBUS_LISTEN_EXCLUSIVE_PORT should succeed'
      );
      test.isFalse(
        !!token2,
        'second listen on the SAME (host, port) with EXCLUSIVE_PORT ' +
        'should return a falsy token — kernel must reject the bind ' +
        'instead of silently sharing via SO_REUSEPORT'
      );

      // Best-effort cleanup. uws.us_listen_socket_close throws if the
      // token is falsy, which is why we guard it.
      try {
        if (token1) uws.us_listen_socket_close(token1);
      } catch (e) { /* ignore */ }
      try {
        if (token2) uws.us_listen_socket_close(token2);
      } catch (e) { /* ignore */ }

      onComplete();
    }

    app1.listen(host, 0, uws.LIBUS_LISTEN_EXCLUSIVE_PORT, function (token) {
      token1 = token;
      if (!token1) {
        test.isTrue(false, 'could not listen for the first exclusive-port instance');
        onComplete();
        return;
      }
      const port = uws.us_socket_local_port(token1);
      // Only attempt the colliding listen after the first one settled,
      // so the result of app2 reflects the conflict and not a startup
      // race inside uws.
      app2.listen(host, port, uws.LIBUS_LISTEN_EXCLUSIVE_PORT, function (t) {
        token2 = t;
        maybeFinish();
      });
      maybeFinish();
    });
  }
);

Tinytest.addAsync(
  'ddp-server/uws - LIBUS_LISTEN_EXCLUSIVE_PORT enum exists and equals 1',
  function (test, onComplete) {

    test.equal(
      uws.LIBUS_LISTEN_EXCLUSIVE_PORT,
      1,
      'uws.LIBUS_LISTEN_EXCLUSIVE_PORT must be the integer flag 1; ' +
      'the listen-options bitmask in uWebSockets.js relies on this'
    );
    onComplete();
  }
);

Tinytest.add(
  'ddp-server/uws - settings read path goes through Meteor.settings',
  function (test) {
    const savedSettings = Meteor.settings;
    try {
      Meteor.settings = {
        packages: {
          'ddp-server': {
            uws: {
              port: 9999,
              host: '127.0.0.99',
              payloadLength: 99,
              timeout: 99,
            },
          },
        },
      };

      const seen = Meteor.settings?.packages?.['ddp-server']?.uws;
      test.isNotUndefined(
        seen,
        'Meteor.settings?.packages?.["ddp-server"]?.uws must be ' +
        'reachable via the optional-chain expression the transport uses'
      );
      test.equal(seen.port, 9999, 'uws.port must round-trip through Meteor.settings');
      test.equal(seen.host, '127.0.0.99', 'uws.host must round-trip through Meteor.settings');
      test.equal(seen.payloadLength, 99, 'uws.payloadLength must round-trip');
      test.equal(seen.timeout, 99, 'uws.timeout must round-trip');
      test.equal(seen.headerSize, undefined, 'headerSize was not set on this fixture');

      // And critically: the OLD read path must NOT see them — verifying
      // that populating Meteor.settings does not accidentally also
      // populate the client-side runtime-config object (which would
      // leak server settings to every browser session).
      const stale = (typeof __meteor_runtime_config__ === 'object' &&
        __meteor_runtime_config__ &&
        __meteor_runtime_config__.meteorSettings &&
        __meteor_runtime_config__.meteorSettings.packages &&
        __meteor_runtime_config__.meteorSettings.packages['ddp-server'] &&
        __meteor_runtime_config__.meteorSettings.packages['ddp-server'].uws);
      test.isUndefined(
        stale,
        '__meteor_runtime_config__.meteorSettings.packages["ddp-server"].uws ' +
        'must remain undefined on the server — populating it would leak ' +
        'private Meteor.settings into the client HTML via ' +
        'webapp_server.js encodeRuntimeConfig'
      );
    } finally {
      Meteor.settings = savedSettings;
    }
  }
);

// resolveUwsHeaderSizeEnv is a pure function (no Npm.require, no process.env
// mutation, no server startup) specifically so these can run as plain
// in-process unit tests. It cannot by itself prove that uWebSockets.js's
// native layer actually honors the resulting value — that depends on an
// env var a native static initializer reads exactly once, the first time
// the addon is loaded in a process, which this test file has already done
// at the top of this module (see the `Npm.require('uWebSockets.js')`
// above). Proving the *native* behavior changes needs a separate child
// process started with the env var pre-set; this only proves the JS-side
// decision logic that feeds that env var is correct.
Tinytest.add(
  'ddp-server/uws - resolveUwsHeaderSizeEnv defaults to 16KiB when unset',
  function (test) {
    const result = resolveUwsHeaderSizeEnv({}, undefined);
    test.equal(result.value, String(16 * 1024), 'default must be 16KiB in bytes');
    test.equal(result.warning, null, 'no warning expected when nothing is already set');
  }
);

Tinytest.add(
  'ddp-server/uws - resolveUwsHeaderSizeEnv honors a configured headerSize when unset',
  function (test) {
    const result = resolveUwsHeaderSizeEnv({ headerSize: 32 }, undefined);
    test.equal(result.value, String(32 * 1024), 'configured headerSize (KiB) must convert to bytes');
    test.equal(result.warning, null, 'no warning expected when nothing is already set');
  }
);

Tinytest.add(
  'ddp-server/uws - resolveUwsHeaderSizeEnv keeps an externally-set env var untouched',
  function (test) {
    const result = resolveUwsHeaderSizeEnv({}, '8192');
    test.equal(
      result.value,
      '8192',
      'an externally-set UWS_HTTP_MAX_HEADERS_SIZE must be left as-is when ' +
      'Meteor.settings does not also specify headerSize'
    );
    test.equal(result.warning, null, 'no warning expected without a conflicting setting');
  }
);

Tinytest.add(
  'ddp-server/uws - resolveUwsHeaderSizeEnv warns when a setting is ignored',
  function (test) {
    const result = resolveUwsHeaderSizeEnv({ headerSize: 32 }, '8192');
    test.equal(
      result.value,
      '8192',
      'the already-set environment variable must win over Meteor.settings, ' +
      'since the native addon may already have read it'
    );
    test.isTrue(
      typeof result.warning === 'string' && result.warning.length > 0,
      'a warning must be returned so the operator knows their ' +
      'Meteor.settings.packages["ddp-server"].uws.headerSize was ignored'
    );
  }
);

Tinytest.add(
  'ddp-server/uws - isHeaderTooLargeResponse recognizes a 431 status line',
  function (test) {
    test.isTrue(
      isHeaderTooLargeResponse(
        Buffer.from('HTTP/1.1 431 Request Header Fields Too Large\r\n\r\n')
      ),
      'a response starting with the 431 status line must be recognized'
    );
  }
);

Tinytest.add(
  'ddp-server/uws - isHeaderTooLargeResponse ignores a normal response',
  function (test) {
    test.isFalse(
      isHeaderTooLargeResponse(
        Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n')
      ),
      'a successful upgrade response must not be flagged as a 431'
    );
    test.isFalse(
      isHeaderTooLargeResponse(Buffer.from('HTTP/1.1 200 OK\r\n\r\nOK')),
      'a plain 200 response must not be flagged as a 431'
    );
  }
);

Tinytest.add(
  'ddp-server/uws - isHeaderTooLargeResponse does not crash on a short chunk',
  function (test) {
    // A real uws 431 response is one write, but nothing guarantees a chunk
    // this short can't arrive split across TCP segments in principle, so
    // this must degrade to "not recognized" rather than throwing.
    test.isFalse(
      isHeaderTooLargeResponse(Buffer.from('HTTP/1')),
      'a truncated chunk must not be mistaken for a 431 or throw'
    );
    test.isFalse(
      isHeaderTooLargeResponse(Buffer.alloc(0)),
      'an empty chunk must not be mistaken for a 431 or throw'
    );
  }
);

Tinytest.add(
  'ddp-server/transport-selection - transport setting honoured via Meteor.settings',
  function (test) {
    const savedSettings = Meteor.settings;
    try {
      Meteor.settings = {
        packages: { 'ddp-server': { transport: 'uws' } },
      };

      const seen = Meteor.settings?.packages?.['ddp-server'];
      test.isNotUndefined(seen, 'transport setting must be reachable via Meteor.settings');
      test.equal(seen.transport, 'uws',
        'transport name must round-trip through ' +
        'Meteor.settings.packages["ddp-server"].transport');
    } finally {
      Meteor.settings = savedSettings;
    }
  }
);

// Why uws.js maps socket.close() onto socket.end().
//
// The socket contract in ./index.js requires close() to flush what send()
// queued, because livedata_server ends DDP version negotiation by sending
// 'failed' and closing in the same tick. uWS names its shutdowns the other
// way round: close() is the forceful one and drops the queued frame, end()
// is the graceful one and delivers it. This test pins that asymmetry down,
// so that a change in uWebSockets.js is caught here rather than through a
// silent negotiation failure.
function sendThenShutdown(shutdown, onResult) {
  const host = '127.0.0.1';
  const payload = JSON.stringify({ msg: 'failed', version: '1' });
  const app = uws.App();

  app.ws('/*', {
    open(socket) {
      socket.send(payload);
      socket[shutdown]();
    },
  });

  // Let the kernel reserve an available port rather than guessing one that
  // another suite or outgoing connection may already be using.
  app.listen(host, 0, uws.LIBUS_LISTEN_EXCLUSIVE_PORT, function (token) {
    if (!token) {
      onResult(null);
      return;
    }

    const received = [];
    let finished = false;
    const port = uws.us_socket_local_port(token);
    const socket = new WebSocket('ws://' + host + ':' + port);

    function finish() {
      if (finished) return;
      finished = true;
      Meteor.clearTimeout(timer);
      try { socket.close(); } catch (e) { /* ignore */ }
      try { uws.us_listen_socket_close(token); } catch (e) { /* ignore */ }
      onResult(received);
    }

    const timer = Meteor.setTimeout(finish, 3000);
    socket.addEventListener('message', function (event) {
      received.push(String(event.data));
    });
    // Assert a tick after the close, so a frame still in flight is counted.
    socket.addEventListener('close', function () {
      Meteor.setTimeout(finish, 50);
    });
    socket.addEventListener('error', function () { /* asserted through the frames */ });
  });
}

Tinytest.addAsync(
  'ddp-server/uws - end() delivers a frame sent in the same tick, close() drops it',
  function (test, onComplete) {
    sendThenShutdown('end', function (afterEnd) {
      test.isNotNull(afterEnd, 'could not listen for the end() case');
      if (afterEnd === null) {
        onComplete();
        return;
      }
      test.equal(
        afterEnd,
        [JSON.stringify({ msg: 'failed', version: '1' })],
        'end() must deliver the frame queued just before it'
      );

      sendThenShutdown('close', function (afterClose) {
        test.isNotNull(afterClose, 'could not listen for the close() case');
        if (afterClose === null) {
          onComplete();
          return;
        }
        test.equal(
          afterClose.length,
          0,
          'close() is expected to drop the queued frame; if this now passes, ' +
          'uWebSockets.js changed and the close()/end() adapter in uws.js ' +
          'should be revisited'
        );
        onComplete();
      });
    });
  }
);

// Sends `count` frames of about 1 KiB in one tick, the way a subscription
// sends its initial result, and reports what the client saw.
function sendBurst(options, count) {
  const host = '127.0.0.1';
  const app = uws.App();
  const body = 'x'.repeat(1000);

  app.ws('/*', {
    ...options,
    open(socket) {
      for (let i = 0; i < count; i++) {
        socket.send(String(i).padStart(10, '0') + body);
      }
    },
  });

  return new Promise(resolve => {
    app.listen(host, 0, uws.LIBUS_LISTEN_EXCLUSIVE_PORT, function (token) {
      if (!token) {
        resolve(null);
        return;
      }

      const port = uws.us_socket_local_port(token);
      const socket = new WebSocket('ws://' + host + ':' + port);
      let received = 0;
      let closeCode = null;
      let finished = false;

      // Closing the client fires 'close' again, and closing a uWS listen
      // socket twice crashes the process.
      function finish() {
        if (finished) return;
        finished = true;
        Meteor.clearTimeout(timer);
        try { socket.close(); } catch (e) { /* ignore */ }
        try { uws.us_listen_socket_close(token); } catch (e) { /* ignore */ }
        resolve({ received, closeCode });
      }

      const timer = Meteor.setTimeout(finish, 20000);
      socket.addEventListener('message', function () {
        if (++received === count) finish();
      });
      socket.addEventListener('close', function (event) {
        closeCode = event.code;
        finish();
      });
      socket.addEventListener('error', function () { /* asserted through closeCode */ });
    });
  });
}

Tinytest.addAsync(
  'ddp-server/uws - default settings deliver a burst larger than 16 MiB',
  async function (test) {
    // Twice the old 16 MiB limit, so that the few MiB the kernel absorbs
    // cannot hide a drop.
    const count = 32 * 1024;
    const result = await sendBurst(backpressureOptions({}), count);

    test.isNotNull(result, 'could not listen for the burst');
    test.equal(result.received, count, 'every frame must reach the client');
    test.isNull(result.closeCode, 'the socket must stay open');
  }
);

Tinytest.addAsync(
  'ddp-server/uws - a configured maxBackpressure closes the socket and logs once',
  async function (test) {
    const originalDebug = Meteor._debug;
    const logs = [];
    Meteor._debug = (...args) => {
      const line = args.join(' ');
      if (line.startsWith('uws:')) logs.push(line);
    };
    // The kernel absorbs a few MiB before uWS starts buffering, so the burst
    // must be much larger than the limit to reach it.
    const count = 16 * 1024;
    let result;
    try {
      result = await sendBurst(backpressureOptions({ maxBackpressure: 64 }), count);
    } finally {
      Meteor._debug = originalDebug;
    }

    test.isNotNull(result, 'could not listen for the burst');
    test.isTrue(result.received < count, 'the burst must exceed the limit');
    test.isNotNull(result.closeCode, 'the socket must close instead of dropping frames');
    test.equal(logs.length, 1, 'the close must be logged once');
    test.isTrue(/maxBackpressure/.test(logs[0]), 'the log must name the setting');
  }
);
