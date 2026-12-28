import zlib from 'node:zlib';

// permessage-deflate2 (0.1.8) inflates every incoming WebSocket message into an
// unbounded list of chunks and concatenates them before websocket-driver gets
// to check the decompressed size. A small compressed frame can therefore
// expand to many times its wire size in server memory first (CWE-409).
//
// configureBoundedDeflate() bounds that memory in three places:
// - Per message: the inflater fails a message once its output passes
//   maxInflatedBytes.
// - Per socket: a socket inflates one message at a time, whatever its
//   context-takeover setting, and fails once the messages waiting behind
//   that one pass maxQueuedMessages or maxQueuedBytes.
// - Per process: all sockets together hold at most inflateBudgetBytes of
//   inflated output for the messages they are inflating.
// A failed message reaches websocket-driver as an error whose `type` names the
// close code: 1009 (too_large) past maxInflatedBytes, the code the driver's own
// size check sends, and 1008 (policy_violation) past the queue or budget.
// websocket-driver before 0.8 ignores `type` and closes with 1010.

// websocket-driver's default maxLength (lib/websocket/driver/base.js) is the
// size at which the driver already rejects a decompressed payload. Capping at
// the same value rejects the same oversized messages without first buffering
// past it, and leaves every message the driver would accept unchanged.
export const DEFAULT_MAX_INFLATED_BYTES = 0x3ffffff; // ~64 MiB

// Room for four maximum-size messages at once. A DDP message is usually a few
// KiB and holds the budget only while it inflates, so legitimate traffic uses
// little of it. Without it, every socket could hold a full message at once.
export const DEFAULT_INFLATE_BUDGET_BYTES = 4 * DEFAULT_MAX_INFLATED_BYTES; // ~256 MiB

// The limits, read from the environment like SERVER_WEBSOCKET_COMPRESSION.
export function readInflateLimits(env = process.env) {
  const maxInflatedBytes = readBytes(
    env,
    'SERVER_WEBSOCKET_MAX_INFLATED_BYTES',
    DEFAULT_MAX_INFLATED_BYTES,
  );
  return {
    maxInflatedBytes,
    inflateBudgetBytes: readBytes(
      env,
      'SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES',
      DEFAULT_INFLATE_BUDGET_BYTES,
    ),
    // The messages waiting behind the one a socket inflates may hold as much
    // input as one maximum-size message. websocket-driver already lets a
    // socket buffer that much for a single frame.
    maxQueuedBytes: maxInflatedBytes,
    // A waiting message holds about 1.2 KiB of heap in websocket-driver,
    // websocket-extensions and the queue, however small it is. One message
    // per KiB keeps that bookkeeping near maxQueuedBytes too.
    maxQueuedMessages: Math.ceil(maxInflatedBytes / 1024),
  };
}

function readBytes(env, name, defaultBytes) {
  const value = env[name];
  if (value === undefined || value === '') return defaultBytes;
  const bytes = Number(value);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(
      name + ' must be a positive number of bytes, got ' + JSON.stringify(value),
    );
  }
  return bytes;
}

// websocket-driver closes the socket with the code its ERRORS table gives `type`.
function closeError(message, type) {
  return Object.assign(new Error(message), { type });
}

// permessage-deflate2 configured with `options`, with inbound inflation bounded
// by `limits` (see readInflateLimits). Every server session of the returned
// extension shares one budget, so configure it once per process.
export function configureBoundedDeflate(
  permessageDeflate,
  options,
  limits,
  baseZlib = zlib,
) {
  const budget = { maxBytes: limits.inflateBudgetBytes, usedBytes: 0 };
  const extension = permessageDeflate.configure({
    ...options,
    // Set last, so SERVER_WEBSOCKET_COMPRESSION can never turn the guard off.
    zlib: {
      // Only the incoming, attacker-controlled direction is bounded. The
      // server controls what it compresses outbound.
      createDeflateRaw: (zlibOptions) => baseZlib.createDeflateRaw(zlibOptions),
      createInflateRaw: (zlibOptions) =>
        boundInflater(
          baseZlib.createInflateRaw(zlibOptions),
          limits.maxInflatedBytes,
          budget,
        ),
    },
  });
  return Object.create(extension, {
    createServerSession: {
      value: function (offers) {
        const session = extension.createServerSession(offers);
        return session && inflateOneAtATime(session, limits);
      },
    },
  });
}

// Fails the inflater's current message once it has produced more than
// maxBytes, or once the process holds more than the budget allows.
function boundInflater(inflate, maxBytes, budget) {
  let messageBytes = 0; // charged to the budget until the message settles
  let failed = false;

  function release() {
    budget.usedBytes -= messageBytes;
    messageBytes = 0;
  }

  inflate.on('data', function (chunk) {
    if (failed) return;
    messageBytes += chunk.length;
    budget.usedBytes += chunk.length;
    let error;
    if (messageBytes > maxBytes) {
      error = closeError('Inflated WebSocket message exceeds the maximum size', 'too_large');
    } else if (budget.usedBytes > budget.maxBytes) {
      error = closeError(
        'Inflated WebSocket message exceeds the inflate budget',
        'policy_violation',
      );
    } else {
      return;
    }
    failed = true;
    release();
    // Hand the failure to permessage-deflate2's own error handler, which
    // rejects this message and leads websocket-driver to close the connection.
    // Emit before destroy so that handler, still attached, runs synchronously;
    // destroy then stops further inflation.
    inflate.emit('error', error);
    inflate.destroy();
  });

  // A zlib error destroys the inflater mid-message. Give the message's bytes
  // back when it closes, whether or not the flush callback still runs.
  inflate.on('close', release);

  // permessage-deflate2 flushes at each message boundary and concatenates the
  // message's chunks in the flush callback.
  const flush = inflate.flush.bind(inflate);
  inflate.flush = function (callback) {
    flush(function (error) {
      try {
        // A failed message already reported its error through the 'error'
        // event. Skip the callback, so its chunks are dropped, not copied.
        if (!failed && !error) callback();
      } finally {
        // The callback concatenates and delivers the message synchronously,
        // so releasing afterwards keeps that copy inside the budget too.
        release();
      }
    });
  };

  return inflate;
}

// permessage-deflate2 inflates one message at a time per socket only under
// context takeover. A client that negotiates client_no_context_takeover gets a
// fresh inflater per message, and websocket-extensions starts each message as
// soon as it arrives, so one socket could inflate any number of messages at
// once. Queue messages so each socket inflates one at a time.
//
// Nothing in the transport bounds the messages waiting behind the one being
// inflated. sockjs never pauses its socket, websocket-driver's maxLength
// limits one frame rather than how many arrive, and websocket-extensions holds
// every message, compressed or not, until the ones before it settle. So the
// queue holds uncompressed messages too, and fails them all past its limits.
function inflateOneAtATime(session, limits) {
  const processIncomingMessage = session.processIncomingMessage.bind(session);
  // waiting[head] is the oldest waiting message. Array#shift copies a large
  // array on every call, and draining 65,536 uncompressed messages with it
  // blocked the event loop for two seconds.
  let waiting = [];
  let head = 0;
  let waitingBytes = 0;
  let busy = false;
  let draining = false;
  let failure = null;

  // websocket-driver closes the socket on the first failure. Fail the
  // messages still waiting at once instead of inflating them. This also keeps
  // a context-takeover session from reusing its destroyed inflater.
  function fail(error) {
    failure = failure || error;
    const failed = waiting.slice(head);
    waiting = [];
    head = 0;
    waitingBytes = 0;
    for (const [, callback] of failed) callback(failure);
  }

  function next() {
    // An uncompressed message settles synchronously. Keep its callback from
    // calling back in here, so a long run of them cannot overflow the stack.
    if (draining) return;
    draining = true;
    while (!busy && head < waiting.length) {
      const [message, callback] = waiting[head];
      waiting[head++] = undefined;
      waitingBytes -= message.data.length;
      busy = true;
      processIncomingMessage(message, function (error, result) {
        busy = false;
        if (error) fail(error);
        callback(error, result);
        next();
      });
    }
    // Drop the slots already taken once they are half the array, so a socket
    // that never fully drains does not grow it forever.
    if (head * 2 > waiting.length) {
      waiting = waiting.slice(head);
      head = 0;
    }
    draining = false;
  }

  session.processIncomingMessage = function (message, callback) {
    if (failure) return callback(failure);
    waiting.push([message, callback]);
    waitingBytes += message.data.length;
    next();
    let limit;
    if (waiting.length - head > limits.maxQueuedMessages) limit = 'message';
    else if (waitingBytes > limits.maxQueuedBytes) limit = 'byte';
    else return;
    fail(
      closeError(
        'WebSocket messages waiting to inflate exceed the queue ' + limit + ' limit',
        'policy_violation',
      ),
    );
  };

  return session;
}
