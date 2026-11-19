// How long other `upgrade` listeners have to claim a socket that sockjs does
// not route. Node's HTTP server gives a client the same 60 seconds
// (`headersTimeout`) to send its request headers.
const UNCLAIMED_UPGRADE_TIMEOUT_MS = 60 * 1000;

/**
 * Close upgrade requests that no `upgrade` listener routes.
 *
 * Node removes the socket's timeout and error handlers before it emits
 * `upgrade`, so an unrouted socket stays open until the client leaves, and a
 * client reset on it raises an unhandled `error` event.
 *
 * Call this right before sockjs replaces the `upgrade` listeners. sockjs
 * calls the replaced listeners, in order, only for paths it does not route,
 * so the listener prepended here runs only for those paths, before the
 * replaced listeners and before listeners added later. It always handles
 * socket errors. It replies 400 and closes the socket when no other `upgrade`
 * listener exists. If one exists, registered before or after StreamServer
 * (such as the rspack HMR proxy), it could own the socket, so the socket is
 * closed only if no listener claimed it within `unclaimedTimeoutMs`.
 */
export function closeUnroutedUpgrades(
  httpServer,
  { unclaimedTimeoutMs = UNCLAIMED_UPGRADE_TIMEOUT_MS } = {}
) {
  const hasEarlierListener = httpServer.listenerCount('upgrade') > 0;

  httpServer.prependListener('upgrade', function (req, socket) {
    socket.on('error', () => socket.destroy());
    if (hasEarlierListener || httpServer.listenerCount('upgrade') > 1) {
      destroyIfUnclaimed(socket, unclaimedTimeoutMs);
      return;
    }
    socket.end(
      'HTTP/1.1 400 Bad Request\r\n' +
      'Connection: close\r\n' +
      '\r\n',
      () => socket.destroy()
    );
  });
}

// A listener claims an upgrade by subscribing to the socket's events, as `ws`
// (`handleUpgrade`) and `http-proxy-3` do before they answer, so it can finish
// the handshake on its own schedule. Writing to the socket after the upgrade
// began is also a claim. A reused keep-alive connection already carries the
// responses to earlier requests, so only later bytes count. While Node still
// owes the response to a pipelined request (`socket._httpMessage`), it writes
// that response after the upgrade began, so no bytes count. A timer, unlike
// `socket.setTimeout()`, does not change the idle timeout of a socket that a
// listener claimed.
function destroyIfUnclaimed(socket, timeoutMs) {
  let timer;
  // Added before the snapshot so that it does not count as a claim.
  socket.once('close', () => clearTimeout(timer));
  const unclaimedListeners = socketListeners(socket);
  const unclaimedBytes = socket._httpMessage ? Infinity : socket.bytesWritten;
  timer = setTimeout(() => {
    const claimed = socket.bytesWritten > unclaimedBytes ||
      [...socketListeners(socket)]
        .some((listener) => !unclaimedListeners.has(listener));
    if (!claimed) socket.destroy();
  }, timeoutMs);
  timer.unref();
}

function socketListeners(socket) {
  return new Set(
    socket.eventNames().flatMap((name) => socket.rawListeners(name))
  );
}
