import { EventEmitter } from 'events';
import net from 'node:net';

export function decodeUwsAddress(address) {
  return Buffer.from(address).toString();
}

export function createProxyAddressTracker() {
  const pending = new Map();
  const normalizeAddress = address => {
    const ipVersion = net.isIP(address);
    if (!ipVersion) return address;
    return new net.SocketAddress({
      address,
      port: 0,
      family: ipVersion === 6 ? 'ipv6' : 'ipv4',
    }).address;
  };
  const keyFor = (address, port) => `${normalizeAddress(address)}\0${port}`;

  return {
    record(proxySocket, clientAddress) {
      if (
        typeof proxySocket.localAddress !== 'string' ||
        typeof proxySocket.localPort !== 'number' ||
        typeof clientAddress !== 'string'
      ) {
        return () => {};
      }

      const key = keyFor(proxySocket.localAddress, proxySocket.localPort);
      const entry = { clientAddress };
      pending.set(key, entry);

      // Check the entry identity so cleanup from an older socket cannot erase
      // a newer connection that reused the same local address and port.
      return () => {
        if (pending.get(key) === entry) pending.delete(key);
      };
    },

    consume(proxyAddress, proxyPort) {
      const key = keyFor(proxyAddress, proxyPort);
      const entry = pending.get(key);
      if (!entry) return proxyAddress;
      pending.delete(key);
      return entry.clientAddress;
    },
  };
}

// Above maxBackpressure, uWS drops each frame and keeps the socket open, which
// breaks the send() contract in ./index.js: a client then misses DDP messages
// and never learns it. 0 buffers without limit, as sockjs does. A configured
// limit closes the socket instead, so the client reconnects to a consistent
// state. uWS stores the limit as a 32-bit unsigned integer, so a value it
// cannot hold would wrap to a tiny limit: treat it as no limit.
export function backpressureOptions(settings) {
  const requested = Number(settings.maxBackpressure);
  const maxBackpressure = requested > 0 && requested < 2 ** 22 ? requested : 0;
  return {
    maxBackpressure: maxBackpressure * 1024,
    closeOnBackpressureLimit: true,
    dropped(socket) {
      if (socket.backpressureLimitReached) return;
      socket.backpressureLimitReached = true;
      Meteor._debug(
        `uws: closing the DDP connection of ${socket.remoteAddress}, which buffered ` +
        `more than ${maxBackpressure} KiB ` +
        '(Meteor.settings.packages["ddp-server"].uws.maxBackpressure)'
      );
    },
  };
}

/**
 * Configuration via Meteor.settings:
 *   { "packages": { "ddp-server": { "transport": "uws", "uws": { "port": 5001, "host": "127.0.0.1", "payloadLength": 48, "timeout": 45, "maxBackpressure": 0 } } } }
 */
export function createUwsTransport() {
  return {
    name: 'uws',
    setup(httpServer, pathPrefix, options) {
      const emitter = new EventEmitter();
      const uws = Npm.require('uWebSockets.js');

      const settings = Meteor.settings?.packages?.['ddp-server']?.uws || {};
      const uwsPort = Number(settings.port) || 5001;
      const uwsPayloadLength = Number(settings.payloadLength) || 48;
      const uwsSocketTimeout = Number(settings.timeout) || 45;
      const uwsHost = settings.host || '127.0.0.1';
      const uwsProxyHost = uwsHost === '0.0.0.0'
        ? '127.0.0.1'
        : uwsHost === '::'
          ? '::1'
          : uwsHost;

      // WeakMaps for event listeners (uWS sockets don't have EventEmitter).
      // WeakMap allows automatic GC if uWS drops a socket without firing close.
      // Values are arrays so multiple consumers (e.g. stream_server and
      // livedata_server) can each register a 'close' or 'data' listener.
      const closeListeners = new WeakMap();
      const messageListeners = new WeakMap();
      const proxyAddresses = createProxyAddressTracker();

      const uwsApp = uws.App();

      uwsApp.get('/*', function (res) {
        res.end('OK');
      });

      uwsApp.ws('/*', {
        ...backpressureOptions(settings),
        maxPayloadLength: uwsPayloadLength * 1024,
        idleTimeout: uwsSocketTimeout,

        open(socket) {
          // Adapt uWS socket to the interface expected by _onConnection.
          // uWS sockets don't have EventEmitter methods, so we provide them.
          socket.on = function (event, callback) {
            const map = event === 'close' ? closeListeners
              : event === 'data' ? messageListeners
                : null;
            if (!map) return;
            const list = map.get(socket);
            if (list) {
              list.push(callback);
            } else {
              map.set(socket, [callback]);
            }
          };

          socket.setWebsocketTimeout = function () {
            // uWS manages its own timeouts internally
          };

          // uWS names its two shutdowns the other way round from the socket
          // contract in ./index.js: close() is documented as "Forcefully
          // closes this WebSocket [...] No WebSocket close message is sent"
          // and drops what send() queued, while end() closes gracefully and
          // delivers it. livedata_server ends DDP version negotiation by
          // sending 'failed' and closing in the same tick, so close() must
          // map onto end() or that frame never reaches the client.
          socket.close = function () {
            socket.end();
          };

          socket.protocol = 'websocket-raw';
          socket.headers = socket.headers || {};

          emitter.emit('connection', socket);
        },

        upgrade(res, req, context) {
          const headers = {};
          req.forEach((key, value) => {
            headers[key] = value;
          });

          const proxyAddress = decodeUwsAddress(
            res.getRemoteAddressAsText()
          );
          const remoteAddress = proxyAddresses.consume(
            proxyAddress,
            res.getRemotePort()
          );

          res.upgrade(
            { headers, remoteAddress },
            req.getHeader('sec-websocket-key'),
            req.getHeader('sec-websocket-protocol'),
            req.getHeader('sec-websocket-extensions'),
            context,
          );
        },

        close(socket) {
          socket.isClosed = true;
          const listeners = closeListeners.get(socket);
          closeListeners.delete(socket);
          messageListeners.delete(socket);
          if (listeners) {
            for (const cb of listeners) {
              try { cb(); } catch (e) { Meteor._debug('uws close listener threw', e); }
            }
          }
        },

        message(socket, message, isBinary) {
          if (isBinary) return;
          const listeners = messageListeners.get(socket);
          if (!listeners || listeners.length === 0) return;
          const str = Buffer.from(message).toString('utf-8');
          for (const cb of listeners) {
            try { cb(str); } catch (e) { Meteor._debug('uws data listener threw', e); }
          }
        }
      });

      // Pass LIBUS_LISTEN_EXCLUSIVE_PORT so uWS does not enable SO_REUSEPORT
      // on this listening socket. With SO_REUSEPORT (uWS's default), two
      // Meteor processes in the same kernel network namespace will both
      // succeed in binding the same `(host, port)` tuple, and the kernel
      // will then load-balance inbound connections between them — splitting
      // WS upgrade traffic across unrelated app processes. With EXCLUSIVE,
      // the second instance gets EADDRINUSE and `token` is false here, so
      // we throw a loud, actionable error instead of silently leaking
      // traffic. Operators running multiple Meteor instances on one host
      // must pick a distinct `Meteor.settings.packages["ddp-server"].uws.port`
      // (or `host`) per process.
      uwsApp.listen(uwsHost, uwsPort, uws.LIBUS_LISTEN_EXCLUSIVE_PORT, (token) => {
        if (!token) {
          throw new Error(
            'uWebSockets.js: failed to listen on ' + uwsHost + ':' + uwsPort +
            ' (address already in use). Another Meteor instance in this ' +
            'network namespace is already bound to this port. Set a ' +
            'distinct Meteor.settings.packages["ddp-server"].uws.port ' +
            '(or .host) for each instance.'
          );
        }
      });

      // Reject plain HTTP requests to /websocket
      WebApp.rawConnectHandlers.use(function (req, res, next) {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        if (pathname === pathPrefix + '/websocket' ||
          pathname === pathPrefix + '/websocket/') {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Not a valid websocket request');
        } else {
          next();
        }
      });

      // Proxy WebSocket upgrade requests from the main HTTP server to uWS.
      // This is necessary because uWS runs on its own port.
      proxyWebsocketToUws(
        httpServer,
        pathPrefix,
        uwsProxyHost,
        uwsPort,
        proxyAddresses
      );

      return emitter;
    }
  };
}

/**
 * Proxy HTTP upgrade requests on /websocket from the main Meteor HTTP server
 * to the uWebSockets.js server via a raw TCP connection.
 */
function proxyWebsocketToUws(
  httpServer,
  pathPrefix,
  uwsHost,
  uwsPort,
  proxyAddresses
) {
  const oldUpgradeListeners = httpServer.listeners('upgrade').slice(0);
  httpServer.removeAllListeners('upgrade');

  httpServer.on('upgrade', function (req, rawSocket, head) {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      rawSocket.on('error', () => rawSocket.destroy());
      rawSocket.end(
        'HTTP/1.1 400 Bad Request\r\n' +
        'Connection: close\r\n' +
        '\r\n',
        () => rawSocket.destroy()
      );
      return;
    }

    if (pathname === pathPrefix + '/websocket' ||
      pathname === pathPrefix + '/websocket/') {

      // Build the raw HTTP upgrade request to forward to uWS
      let forgetProxyAddress = () => {};
      const uwsSocket = net.createConnection(uwsPort, uwsHost, function () {
        forgetProxyAddress = proxyAddresses.record(
          uwsSocket,
          rawSocket.remoteAddress
        );
        let headers = '';
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          headers += req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\r\n';
        }

        const httpRequest =
          req.method + ' ' + req.url + ' HTTP/' + req.httpVersion + '\r\n' +
          headers + '\r\n';

        uwsSocket.write(httpRequest);
        if (head && head.length) uwsSocket.write(head);

        rawSocket.pipe(uwsSocket);
        uwsSocket.pipe(rawSocket);
      });

      uwsSocket.on('error', function () {
        forgetProxyAddress();
        if (rawSocket.writable) {
          rawSocket.write(
            'HTTP/1.1 502 Bad Gateway\r\n' +
            'Connection: close\r\n' +
            'Content-Type: text/plain\r\n' +
            '\r\n' +
            '502 Bad Gateway: Upstream WebSocket server unreachable.'
          );
        }
        rawSocket.destroy();
      });

      uwsSocket.on('close', function () {
        forgetProxyAddress();
      });

      rawSocket.on('error', function () {
        if (uwsSocket.writable) uwsSocket.destroy();
      });
    } else {
      // Pass to other upgrade handlers (HMR, etc.)
      for (let i = 0; i < oldUpgradeListeners.length; i++) {
        oldUpgradeListeners[i].call(httpServer, req, rawSocket, head);
      }
    }
  });
}
