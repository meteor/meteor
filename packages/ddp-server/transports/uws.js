import { EventEmitter } from 'events';
import net from 'node:net';

// Max value of an incoming WebSocket message in KiB.
const DEFAULT_PAYLOAD_LENGTH_KIB = 64 * 1024;

// Close reason uWS reports when a message exceeds maxPayloadLength.
const UWS_TOO_BIG_MESSAGE_REASON = 'Received too big message';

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
 *   { "packages": { "ddp-server": { "transport": "uws", "uws": { "port": 5001, "host": "127.0.0.1", "payloadLength": 65536, "headerSize": 16, "timeout": 45, "maxBackpressure": 0 } } } }
 *
 * `headerSize` is in KiB, matching `payloadLength`. It controls the
 * maximum combined size of the HTTP request line and headers during the
 * WebSocket handshake (distinct from `payloadLength`, which limits each
 * DDP message once the connection is already open).
 */

// uWebSockets.js has no JS-level option for the handshake's header size
// limit. The native uWS core reads it once, from the
// UWS_HTTP_MAX_HEADERS_SIZE environment variable, the moment its native
// addon is first loaded in this process (uNetworking/uWebSockets's
// HttpParser.h: `MAX_FALLBACK_SIZE`). That means this env var MUST be set
// before the first `Npm.require('uWebSockets.js')` anywhere in the
// process — setting it later, or setting Meteor.settings after the addon
// has loaded, has no effect, because the native static initializer
// already read whatever value existed at that moment.
//
// uWS's compiled-in default is 4KiB (4096 bytes), well below what
// Meteor's previous (pre-uWS) transport allowed (16KiB), which is why a
// normal-sized session cookie or auth header can silently 431 and
// disconnect after upgrading. We restore that 16KiB default here, while
// still letting an operator override it via Meteor.settings.
//
// This is pulled out into its own pure function (no Npm.require, no
// process.env mutation, no server startup) specifically so it can be
// unit tested in isolation: once the native uWS addon is loaded once in
// a process, the env var it read is latched for that process's lifetime,
// so any test exercising the *actual* native behavior needs a separate
// child process. The settings-resolution logic itself has no such
// constraint, and testing it here doesn't need one either.
export function resolveUwsHeaderSizeEnv(settings, currentEnvValue) {
  const uwsHeaderSizeKiB = Number(settings.headerSize) || 16;

  if (currentEnvValue === undefined) {
    return { value: String(uwsHeaderSizeKiB * 1024), warning: null };
  }

  if (settings.headerSize !== undefined) {
    return {
      value: currentEnvValue,
      warning:
        'ddp-server: Meteor.settings.packages["ddp-server"].uws.headerSize ' +
        'was ignored because UWS_HTTP_MAX_HEADERS_SIZE was already set in ' +
        'the environment before Meteor started. Remove the environment ' +
        'variable if you want this setting to take effect, or adjust the ' +
        'environment variable directly instead.',
    };
  }

  return { value: currentEnvValue, warning: null };
}

export function createUwsTransport() {
  return {
    name: 'uws',
    setup(httpServer, pathPrefix, options) {
      const emitter = new EventEmitter();

      const settings = Meteor.settings?.packages?.['ddp-server']?.uws || {};
      const uwsPort = Number(settings.port) || 5001;
      const uwsPayloadLength = Number(settings.payloadLength) || DEFAULT_PAYLOAD_LENGTH_KIB;
      const uwsSocketTimeout = Number(settings.timeout) || 45;

      const { value: resolvedHeaderSizeEnv, warning } = resolveUwsHeaderSizeEnv(
        settings,
        process.env.UWS_HTTP_MAX_HEADERS_SIZE
      );
      if (process.env.UWS_HTTP_MAX_HEADERS_SIZE === undefined) {
        process.env.UWS_HTTP_MAX_HEADERS_SIZE = resolvedHeaderSizeEnv;
      }
      if (warning) {
        Meteor._debug(warning);
      }

      const uws = Npm.require('uWebSockets.js');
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

        close(socket, code, message) {
          // uWS closes a connection whose message exceeds maxPayloadLength
          // without telling the client why (it sees code 1006), so log it.
          if (Buffer.from(message).toString() === UWS_TOO_BIG_MESSAGE_REASON) {
            Meteor._debug(
              'uws: closed a DDP connection because the client sent a ' +
              'message larger than ' + uwsPayloadLength + ' KiB. To allow ' +
              'larger messages, raise Meteor.settings.packages["ddp-server"]' +
              '.uws.payloadLength (in KiB).'
            );
          }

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
        proxyAddresses,
        emitter
      );

      return emitter;
    }
  };
}

// uWS's native layer rejects a handshake whose headers exceed the
// UWS_HTTP_MAX_HEADERS_SIZE limit with a plain "HTTP/1.1 431 ..." response,
// written directly to the socket before any JS callback runs — the proxy
// below otherwise just pipes these bytes through unexamined, which is
// exactly why Meteor currently has no visibility into this rejection at
// all. This only needs to look at the very start of the first response
// chunk: a 431 is the first thing uWS ever writes to a brand-new
// connection, so nothing else can precede it.
//
// Exported as its own pure function (a Buffer/string in, a boolean out) so
// it can be unit tested directly against fixture bytes, without needing a
// real uws server or socket.
export function isHeaderTooLargeResponse(chunk) {
  return chunk.toString('latin1', 0, 32).startsWith('HTTP/1.1 431');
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
  proxyAddresses,
  emitter
) {
  const oldUpgradeListeners = httpServer.listeners('upgrade').slice(0);
  httpServer.removeAllListeners('upgrade');

  httpServer.on('upgrade', function (req, rawSocket, head) {
    const pathname = new URL(req.url, 'http://localhost').pathname;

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

        // Look at only the first chunk uWS sends back, then get out of
        // the way — .pipe() below still forwards every byte (including
        // this first chunk) to the client untouched either way.
        uwsSocket.once('data', function (chunk) {
          if (isHeaderTooLargeResponse(chunk)) {
            Meteor._debug(
              'ddp-server: a WebSocket handshake from ' +
              (rawSocket.remoteAddress || 'an unknown address') +
              ' was rejected with HTTP 431 (request header fields too ' +
              'large). Its headers exceeded ' +
              'Meteor.settings.packages["ddp-server"].uws.headerSize ' +
              '(or the default, 16KiB). If this is a legitimate client ' +
              '(e.g. one sending a large auth header or many cookies), ' +
              'raise that setting.'
            );
            emitter.emit('headerSizeRejected', {
              remoteAddress: rawSocket.remoteAddress,
            });
          }
        });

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