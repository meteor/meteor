import { EventEmitter } from 'events';
import http from 'http';
import net from 'net';
import { createSockJSTransport, redirectWebsocketEndpoint } from './sockjs.js';

// redirectWebsocketEndpoint only uses the EventEmitter listener API
// (listeners / removeAllListeners / addListener) and, for `request` events,
// never touches the response, so a bare EventEmitter is a faithful stand-in
// for the HTTP server in these tests.
function makeServer() {
  return new EventEmitter();
}

Tinytest.add(
  'ddp-server/sockjs - malformed request URL does not crash the request listener',
  function (test) {
    const server = makeServer();
    redirectWebsocketEndpoint(server, '', '/sockjs');

    ['//', '//%5Cexample.com'].forEach(function (badUrl) {
      const request = { url: badUrl };
      let thrown = null;
      // In production this listener runs on the HTTP server's 'request' event;
      // an exception here is uncaught and takes down the whole process.
      try {
        server.emit('request', request);
      } catch (err) {
        thrown = err;
      }
      test.isNull(
        thrown,
        'emitting a request with url ' + JSON.stringify(badUrl) +
        ' must not throw (got ' + (thrown && thrown.message) + ')'
      );
      test.equal(
        request.url,
        badUrl,
        'a malformed URL must be left untouched instead of rewritten'
      );
    });
  }
);

Tinytest.add(
  'ddp-server/sockjs - /websocket is still rewritten to /sockjs/websocket',
  function (test) {
    const server = makeServer();
    redirectWebsocketEndpoint(server, '', '/sockjs');

    [
      ['/websocket', '/sockjs/websocket'],
      ['/websocket/', '/sockjs/websocket'],
      ['/websocket?foo=bar', '/sockjs/websocket?foo=bar'],
      ['/some/other/path', '/some/other/path'],
    ].forEach(function (pair) {
      const input = pair[0];
      const expected = pair[1];
      const request = { url: input };
      server.emit('request', request);
      test.equal(
        request.url,
        expected,
        'request url ' + JSON.stringify(input) + ' should become ' +
        JSON.stringify(expected)
      );
    });
  }
);

// The tests below install the transport on their own HTTP server, so the
// app's other `upgrade` listeners, such as the rspack HMR proxy in a full
// test-packages run, cannot change the outcome.
async function withSockJSServer(run) {
  const httpServer = http.createServer();
  createSockJSTransport().setup(httpServer, '', {
    websocketExtensions: () => [],
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  try {
    await run(httpServer.address().port);
  } finally {
    httpServer.close();
  }
}

function sendUpgrade(port, target, { resetAfterMs } = {}) {
  return new Promise((resolve) => {
    let response = '';
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(
        'GET ' + target + ' HTTP/1.1\r\n' +
        'Host: 127.0.0.1:' + port + '\r\n' +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        '\r\n'
      );
      if (resetAfterMs !== undefined) {
        setTimeout(() => socket.resetAndDestroy(), resetAfterMs);
      }
    });
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('error', () => {});
    socket.on('close', () => setTimeout(() => resolve(response), 100));
  });
}

function openWebSocket(port, target) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + target);
    ws.onopen = () => {
      ws.close();
      resolve('open');
    };
    ws.onerror = () => resolve('error');
  });
}

const WEBSOCKET_TARGETS = [
  '/websocket',
  '/sockjs/websocket',
  '/sockjs/000/abcdefgh/websocket',
];

// sockjs claims every upgrade under its prefix and answers it on the raw
// socket. Only its WebSocket routes are written for that.
const SOCKJS_HTTP_TARGETS = [
  '/sockjs',
  '/sockjs/info',
  '/sockjs/info?t=1',
  '/sockjs/info#/000/abcdefgh/websocket',
  '/sockjs/iframe.html',
  '/sockjs/000/abcdefgh/eventsource',
  '/sockjs/000/abcdefgh/htmlfile?c=callback',
  '/sockjs/000/abcdefgh/jsonp?c=callback',
  '/sockjs/000/abcdefgh/xhr',
];

Tinytest.addAsync(
  'ddp-server/sockjs - upgrade on a sockjs HTTP route gets 400',
  async function (test) {
    await withSockJSServer(async (port) => {
      for (const target of SOCKJS_HTTP_TARGETS) {
        test.matches(await sendUpgrade(port, target), /^HTTP\/1\.1 400 /,
          'an upgrade on ' + target + ' must be rejected before sockjs ' +
          'answers it on the raw socket');
      }
      test.equal(await openWebSocket(port, '/websocket'), 'open',
        'the server must survive upgrades on sockjs HTTP routes');
    });
  }
);

Tinytest.addAsync(
  'ddp-server/sockjs - client reset on a sockjs route upgrade does not ' +
  'stop the server',
  async function (test) {
    await withSockJSServer(async (port) => {
      for (const target of SOCKJS_HTTP_TARGETS.concat(WEBSOCKET_TARGETS)) {
        await sendUpgrade(port, target, { resetAfterMs: 0 });
        await sendUpgrade(port, target, { resetAfterMs: 50 });
      }
      test.equal(await openWebSocket(port, '/websocket'), 'open',
        'a client reset on an upgrade must not stop the server');
    });
  }
);

Tinytest.addAsync(
  'ddp-server/sockjs - WebSocket upgrades on sockjs routes still open',
  async function (test) {
    await withSockJSServer(async (port) => {
      for (const target of WEBSOCKET_TARGETS) {
        test.equal(await openWebSocket(port, target), 'open',
          'a WebSocket upgrade on ' + target + ' must still open');
      }
    });
  }
);
