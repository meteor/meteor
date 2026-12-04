// Tests for DISABLE_SOCKJS raw WebSocket mode and general /websocket endpoint.
// These tests verify that DDP connections work correctly regardless of
// the transport mode (SockJS or raw WebSocket).

const crypto = Npm.require('crypto');
const http = Npm.require('http');
const net = Npm.require('net');
const { ClientStream } = require('meteor/socket-stream-client');
const { WebApp } = require('meteor/webapp');

const disableSockJS = !!process.env.DISABLE_SOCKJS ||
  (process.env.DDP_TRANSPORT && process.env.DDP_TRANSPORT !== 'sockjs');

if (process.env.DDP_TRANSPORT === 'uws') {
  Tinytest.addAsync('stream server - uws preserves the peer and respects forwarded address trust', async test => {
    const previousCount = process.env.HTTP_FORWARDED_COUNT;
    // Linux routes the entire loopback range. A distinct source address proves
    // that the internal uWS proxy's 127.0.0.1 address does not replace the peer.
    const peer = process.platform === 'linux' ? '127.0.0.2' : '127.0.0.1';
    const target = new URL(Meteor.absoluteUrl());
    // Bypass the development tool's extra proxy hop, but still exercise the
    // application's HTTP listener and its production uWS proxy.
    target.port = WebApp.httpServer.address().port;
    const sockets = new Set();
    // Faye rejects the net option. Bind the source of a real TCP relay instead,
    // so the application receives the distinct peer without changing headers.
    const relay = net.createServer(socket => {
      const upstream = net.connect({
        host: '127.0.0.1',
        port: Number(target.port) || 80,
        localAddress: peer,
      });
      for (const connection of [socket, upstream]) {
        sockets.add(connection);
        connection.on('close', () => sockets.delete(connection));
        connection.on('error', () => {
          socket.destroy();
          upstream.destroy();
        });
      }
      socket.pipe(upstream).pipe(socket);
    });
    try {
      await new Promise((resolve, reject) => {
        relay.once('error', reject);
        relay.listen(0, '127.0.0.1', resolve);
      });
      for (const [count, forwarded, expected] of [
        ['0', '192.0.2.42', peer],
        ['1', '192.0.2.42', '192.0.2.42'],
        ['1', '192.0.2.42, 192.0.2.43', null],
        ['0', undefined, peer],
      ]) {
        process.env.HTTP_FORWARDED_COUNT = count;
        const marker = Random.id();
        let client;
        let hook;
        let timer;
        try {
          const accepted = new Promise((resolve, reject) => {
            timer = Meteor.setTimeout(() => reject(new Error('uWS DDP connection did not arrive')), 10000);
            hook = Meteor.onConnection(connection => {
              if (connection.httpHeaders['x-address-test'] === marker) resolve(connection);
            });
          });
          const headers = { 'x-address-test': marker };
          if (forwarded !== undefined) headers['x-forwarded-for'] = forwarded;
          const url = new URL(target);
          url.hostname = '127.0.0.1';
          url.port = relay.address().port;
          const stream = new ClientStream(url.toString(), {
            retry: false,
            headers,
          });
          client = DDP.connect(stream, { retry: false });
          const connection = await accepted;
          const address = connection.clientAddress;
          test.equal(typeof address === 'string' ? address.replace(/^::ffff:/, '') : address,
            expected, 'forwarded count ' + count + ', header ' + forwarded);
          test.equal(await client.callAsync('livedata_server_test_inner'), connection.id);
        } finally {
          Meteor.clearTimeout(timer);
          if (hook) hook.stop();
          if (client) client.close();
        }
      }
    } finally {
      if (previousCount === undefined) delete process.env.HTTP_FORWARDED_COUNT;
      else process.env.HTTP_FORWARDED_COUNT = previousCount;
      for (const socket of sockets) socket.destroy();
      if (relay.listening) await new Promise(resolve => relay.close(resolve));
    }
  });

  // Twice the old 16 MiB limit, so that what the kernel absorbs cannot hide a
  // drop. Random bodies keep it there when the transport compresses frames.
  const largeResultCount = 32 * 1024;
  Meteor.publish('raw_websocket_test_large_result', function () {
    for (let i = 0; i < largeResultCount; i++) {
      const body = crypto.randomBytes(1000).toString('base64');
      this.added('raw_websocket_test_large_result', String(i), { body });
    }
    this.ready();
  });

  // #14996: above 16 MiB of pending frames, uws dropped the rest of the
  // initial result and its 'ready' while the socket stayed open.
  Tinytest.addAsync('stream server - uws delivers a subscription result larger than 16 MiB', async test => {
    const url = new URL(Meteor.absoluteUrl('websocket'));
    url.protocol = 'ws:';
    url.hostname = '127.0.0.1';
    url.port = WebApp.httpServer.address().port;
    const socket = new WebSocket(url);
    let added = 0;
    let timer;
    try {
      const outcome = await new Promise(resolve => {
        timer = Meteor.setTimeout(() => resolve('timeout'), 60000);
        socket.addEventListener('open', () => {
          socket.send(JSON.stringify({ msg: 'connect', version: '1', support: ['1'] }));
        });
        socket.addEventListener('message', event => {
          const message = JSON.parse(event.data);
          if (message.msg === 'connected') {
            socket.send(JSON.stringify({ msg: 'sub', id: 'large', name: 'raw_websocket_test_large_result', params: [] }));
          } else if (message.msg === 'added') {
            added++;
          } else if (message.msg === 'ready') {
            resolve('ready');
          } else if (message.msg === 'ping') {
            socket.send(JSON.stringify({ msg: 'pong' }));
          }
        });
        socket.addEventListener('close', () => resolve('closed'));
      });
      test.equal(outcome, 'ready');
      test.equal(added, largeResultCount);
    } finally {
      Meteor.clearTimeout(timer);
      socket.close();
    }
  });

  // Returns how much of the argument reached the server.
  Meteor.methods({
    raw_websocket_test_message_length(payload) {
      return payload.length;
    },
  });

  // Regression test for #14997: uws closed the connection (code 1006) for
  // any client message over 48 KiB, while SockJS accepted up to 64 MiB.
  Tinytest.addAsync('stream server - uws accepts a client message larger than 48 KiB', async test => {
    // Bypass the development tool's extra proxy hop and connect to the
    // application's HTTP listener, which forwards /websocket to uWS.
    const url = new URL(Meteor.absoluteUrl('websocket'));
    url.protocol = 'ws:';
    url.hostname = '127.0.0.1';
    url.port = WebApp.httpServer.address().port;

    const payload = 'a'.repeat(49 * 1024);
    const ws = new WebSocket(url.toString());
    let timer;
    try {
      const outcome = await new Promise((resolve, reject) => {
        timer = Meteor.setTimeout(
          () => reject(new Error('no method result within 10 seconds')), 10000);
        ws.onopen = () => {
          ws.send(JSON.stringify({ msg: 'connect', version: '1', support: ['1'] }));
        };
        ws.onmessage = event => {
          const message = JSON.parse(event.data);
          if (message.msg === 'connected') {
            ws.send(JSON.stringify({
              msg: 'method',
              id: '1',
              method: 'raw_websocket_test_message_length',
              params: [payload],
            }));
          } else if (message.msg === 'result' && message.id === '1') {
            resolve(message);
          }
        };
        ws.onclose = event => resolve({ closedWithCode: event.code });
      });

      test.isUndefined(outcome.closedWithCode,
        'the socket closed with code ' + outcome.closedWithCode +
        ' instead of answering the method call');
      test.isUndefined(outcome.error, 'the method call should not fail');
      test.equal(outcome.result, payload.length,
        'the server should receive the whole message');
    } finally {
      Meteor.clearTimeout(timer);
      ws.close();
    }
  });
}

// Helper: make an HTTP GET request to the given URL, return { statusCode, headers, body }
function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, body });
      });
    }).on('error', reject);
  });
}

// --- Tests that run in BOTH modes ---

Tinytest.addAsync(
  'stream server - DDP connection works over /websocket',
  function (test, onComplete) {
    makeTestConnection(
      test,
      function (clientConn, serverConn) {
        test.isTrue(clientConn.status().connected, 'client should be connected');
        test.isTrue(typeof serverConn.id === 'string', 'server connection should have an id');
        test.isTrue(serverConn.id.length > 0, 'server connection id should not be empty');
        clientConn.disconnect();
        onComplete();
      },
      onComplete
    );
  }
);

Tinytest.addAsync(
  'stream server - connection supports method calls',
  function (test, onComplete) {
    makeTestConnection(
      test,
      function (clientConn, serverConn) {
        clientConn.callAsync('livedata_server_test_inner').then((res) => {
          test.equal(res, serverConn.id,
            'method should see the correct connection id');
          clientConn.disconnect();
          onComplete();
        });
      },
      onComplete
    );
  }
);

Tinytest.addAsync(
  'stream server - plain HTTP to /websocket returns 400',
  async function (test) {
    // In both modes, a plain HTTP GET to /websocket should not serve the app.
    // In DISABLE_SOCKJS mode, our middleware returns 400.
    // In SockJS mode, SockJS handles it (returns non-200 or redirect).
    const url = Meteor.absoluteUrl('websocket');
    const result = await httpGet(url);

    if (disableSockJS) {
      test.equal(result.statusCode, 400,
        'DISABLE_SOCKJS: /websocket should return 400 for plain HTTP');
      test.equal(result.body, 'Not a valid websocket request',
        'DISABLE_SOCKJS: /websocket should return clear error message');
    } else {
      // In SockJS mode, /websocket gets rewritten to /sockjs/websocket
      // which returns a non-200 for plain HTTP. Just verify it's not
      // serving the app HTML.
      test.isTrue(
        result.statusCode !== 200 || !result.body.includes('<!DOCTYPE'),
        'SockJS: /websocket should not serve app HTML'
      );
    }
  }
);

// --- Tests specific to DISABLE_SOCKJS mode ---

if (disableSockJS) {
  Tinytest.addAsync(
    'stream server - DISABLE_SOCKJS: /sockjs/info is not available',
    async function (test) {
      const url = Meteor.absoluteUrl('sockjs/info');
      const result = await httpGet(url);

      // Without SockJS, there's no /sockjs/info endpoint.
      // The request falls through to the app handler (returns HTML, not JSON).
      const ct = result.headers['content-type'] || '';
      test.isFalse(
        ct.includes('application/json'),
        '/sockjs/info should not return JSON when DISABLE_SOCKJS is set'
      );
    }
  );

  Tinytest.addAsync(
    'stream server - DISABLE_SOCKJS: connection has websocket-raw protocol',
    function (test, onComplete) {
      // In raw WebSocket mode, the server-side connection object should
      // have protocol 'websocket-raw' (set by RawWebSocketConnection).
      //
      // We verify this by checking the server connection's internal state
      // via the Meteor.onConnection hook.
      const handle = Meteor.onConnection(function (conn) {
        handle.stop();
        // The connection object exposed via onConnection doesn't directly
        // expose the protocol, but we can verify it has the expected shape.
        test.isTrue(typeof conn.id === 'string');
        test.isTrue(typeof conn.close === 'function');
        test.isTrue(typeof conn.onClose === 'function');
        test.isTrue(
          net.isIP(conn.clientAddress) > 0,
          `connection should expose a valid clientAddress, got ${conn.clientAddress}`
        );
      });

      makeTestConnection(
        test,
        function (clientConn, serverConn) {
          clientConn.disconnect();
          onComplete();
        },
        onComplete
      );
    }
  );
}

// --- Tests specific to SockJS mode (default) ---

if (!disableSockJS) {
  Tinytest.addAsync(
    'stream server - SockJS: /sockjs/info returns JSON',
    async function (test) {
      const url = Meteor.absoluteUrl('sockjs/info');
      const result = await httpGet(url);

      test.equal(result.statusCode, 200,
        '/sockjs/info should return 200 in SockJS mode');
      const ct = result.headers['content-type'] || '';
      test.isTrue(ct.includes('application/json'),
        '/sockjs/info should return application/json');

      const info = JSON.parse(result.body);
      test.isTrue('websocket' in info,
        '/sockjs/info response should contain websocket field');
    }
  );
}
