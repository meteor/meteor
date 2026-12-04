import http from 'http';
import net from 'net';

// StreamServer is package-scoped, so reach it through the instance that
// Meteor.server created.
const StreamServer = Meteor.server.stream_server.constructor;
const pathPrefix = __meteor_runtime_config__.ROOT_URL_PATH_PREFIX || '';

// The tests below install StreamServer on their own HTTP server, so the app's
// other `upgrade` listeners cannot change the outcome.
async function withStreamServer(run) {
  const httpServer = http.createServer();
  new StreamServer(httpServer);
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
        'GET ' + pathPrefix + target + ' HTTP/1.1\r\n' +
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
    const ws = new WebSocket('ws://127.0.0.1:' + port + pathPrefix + target);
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
    await withStreamServer(async (port) => {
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
    await withStreamServer(async (port) => {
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
    await withStreamServer(async (port) => {
      for (const target of WEBSOCKET_TARGETS) {
        test.equal(await openWebSocket(port, target), 'open',
          'a WebSocket upgrade on ' + target + ' must still open');
      }
    });
  }
);
