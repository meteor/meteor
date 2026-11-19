import http from 'http';
import net from 'net';
import { closeUnroutedUpgrades } from './unrouted_upgrade.js';

// StreamServer is package-scoped, so reach it through the instance that
// Meteor.server created. Each test installs it on its own HTTP server, so the
// app's other `upgrade` listeners cannot change the outcome. No test upgrades
// a sockjs route.
const StreamServer = Meteor.server.stream_server.constructor;
const installStreamServer = (httpServer) => new StreamServer(httpServer);

async function withServer(install, run) {
  const httpServer = http.createServer();
  install(httpServer);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  try {
    await run(httpServer.address().port);
  } finally {
    httpServer.close();
  }
}

function upgradeRequest(port, target) {
  return (
    'GET ' + target + ' HTTP/1.1\r\n' +
    'Host: 127.0.0.1:' + port + '\r\n' +
    'Connection: Upgrade\r\n' +
    'Upgrade: websocket\r\n' +
    '\r\n'
  );
}

function sendUpgrade(port, target, { resetAfterMs } = {}) {
  return new Promise((resolve) => {
    let response = '';
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(upgradeRequest(port, target));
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

// Keep the socket open for `holdMs`, then report what the server sent and
// whether the server closed the socket in that time. With `afterRequest`, the
// upgrade reuses a keep-alive connection, sent either once the server has
// answered a request (`'answered'`) or right behind a request that the server
// answers after the upgrade begins (`'pipelined'`).
function holdUpgrade(port, target, holdMs, { afterRequest } = {}) {
  return new Promise((resolve) => {
    let response = '';
    let closed = false;
    const socket = net.connect(port, '127.0.0.1', () => {
      const request = 'GET / HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\n\r\n';
      if (afterRequest === 'answered') {
        socket.write(request);
        socket.once('data', () => socket.write(upgradeRequest(port, target)));
      } else if (afterRequest === 'pipelined') {
        socket.write(request + upgradeRequest(port, target));
      } else {
        socket.write(upgradeRequest(port, target));
      }
    });
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('error', () => {});
    socket.on('close', () => { closed = true; });
    setTimeout(() => {
      resolve({ response, closed });
      socket.destroy();
    }, holdMs);
  });
}

function answerTeapotOn(target) {
  return function (req, socket) {
    if (req.url !== target) return;
    socket.end(
      'HTTP/1.1 418 I\'m a Teapot\r\nConnection: close\r\n\r\n',
      () => socket.destroy()
    );
  };
}

const LISTENER_ORDERS = {
  before(httpServer, installTransport, listener) {
    httpServer.on('upgrade', listener);
    installTransport(httpServer);
  },
  after(httpServer, installTransport, listener) {
    installTransport(httpServer);
    httpServer.on('upgrade', listener);
  },
};

Tinytest.addAsync(
  'ddp-server/sockjs - upgrade that nothing routes gets 400',
  async function (test) {
    await withServer(installStreamServer, async (port) => {
      test.matches(await sendUpgrade(port, '/unrouted'), /^HTTP\/1\.1 400 /,
        'an upgrade nothing routes must be answered and closed, not left open');
    });
  }
);

Object.entries(LISTENER_ORDERS).forEach(([order, install]) => {
  Tinytest.addAsync(
    `ddp-server/sockjs - upgrade listener added ${order} DDP keeps its ` +
    'endpoint and survives a reset elsewhere',
    async function (test) {
      const listener = answerTeapotOn('/custom');
      await withServer(
        (httpServer) => install(httpServer, installStreamServer, listener),
        async (port) => {
          test.matches(await sendUpgrade(port, '/custom'), /^HTTP\/1\.1 418 /,
            'the listener must still own its endpoint');
          await sendUpgrade(port, '/unrouted', { resetAfterMs: 50 });
          test.matches(await sendUpgrade(port, '/custom'), /^HTTP\/1\.1 418 /,
            'a client reset on an unrouted upgrade must not stop the server');
        }
      );
    }
  );
});

// With another `upgrade` listener present, the fallback cannot tell whether
// that listener will take a socket, so it waits before it closes a socket
// that nothing has claimed. StreamServer uses the default wait. These tests
// install the fallback alone with a short wait.
const WAIT_MS = 100;

function withFallbackAndListener(install, listener, run) {
  const installFallback = (httpServer) =>
    closeUnroutedUpgrades(httpServer, { unclaimedTimeoutMs: WAIT_MS });
  return withServer((httpServer) => {
    httpServer.on('request', (req, res) => {
      setTimeout(() => res.end('ok'), WAIT_MS / 2);
    });
    install(httpServer, installFallback, listener);
  }, run);
}

// Ways a listener takes an upgrade and answers it. `ws` (`handleUpgrade`)
// subscribes to the socket as soon as it takes the upgrade, then answers when
// an async `verifyClient` resolves, which can be after the wait. A raw
// listener can answer within the wait and never subscribe.
const CLAIMS = {
  'subscribes, then answers after the wait':
    { subscribe: true, answerAfterMs: 3 * WAIT_MS },
  'answers within the wait without subscribing':
    { subscribe: false, answerAfterMs: WAIT_MS / 2 },
};

function answerOn(target, { subscribe, answerAfterMs }) {
  return function (req, socket) {
    if (req.url !== target) return;
    if (subscribe) socket.on('error', () => {});
    setTimeout(() => socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Connection: Upgrade\r\n' +
      'Upgrade: websocket\r\n' +
      '\r\n'
    ), answerAfterMs);
  };
}

Object.entries(LISTENER_ORDERS).forEach(([order, install]) => {
  Tinytest.addAsync(
    `ddp-server/unrouted upgrade - with a listener added ${order} DDP, ` +
    'closes sockets that nothing claims in time',
    async function (test) {
      await withFallbackAndListener(install, () => {}, async (port) => {
        const fresh = await holdUpgrade(port, '/unrouted', 5 * WAIT_MS);
        test.equal(fresh.response, '',
          'the fallback must leave the response to the other listener');
        test.isTrue(fresh.closed,
          'a socket that nothing claims must not stay open');

        for (const afterRequest of ['answered', 'pipelined']) {
          const reused = await holdUpgrade(port, '/unrouted', 5 * WAIT_MS,
            { afterRequest });
          test.matches(reused.response, /^HTTP\/1\.1 200 /,
            `the ${afterRequest} request must get its response`);
          test.isTrue(reused.closed,
            `the response to the ${afterRequest} request on a reused ` +
            'connection must not count as a claim on the upgrade');
        }
      });
    }
  );

  Object.entries(CLAIMS).forEach(([claim, options]) => {
    Tinytest.addAsync(
      `ddp-server/unrouted upgrade - with a listener added ${order} DDP ` +
      `that ${claim}, keeps the socket open`,
      async function (test) {
        const listener = answerOn('/claimed', options);
        await withFallbackAndListener(install, listener, async (port) => {
          const claimed = await holdUpgrade(port, '/claimed', 5 * WAIT_MS);
          test.matches(claimed.response, /^HTTP\/1\.1 101 /,
            'the listener must be able to finish its handshake');
          test.isFalse(claimed.closed,
            'the fallback must not close a socket another listener claimed');
        });
      }
    );
  });
});
