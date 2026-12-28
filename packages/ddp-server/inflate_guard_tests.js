import net from 'node:net';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  configureBoundedDeflate,
  readInflateLimits,
  DEFAULT_MAX_INFLATED_BYTES,
  DEFAULT_INFLATE_BUDGET_BYTES,
} from './inflate_guard.js';

const permessageDeflate = Npm.require('permessage-deflate2');

// Small limits keep the tests cheap. The guard's behavior does not depend on
// their size, and the production limits are exercised live below.
const TEST_CAP = 256 * 1024; // 256 KiB
const TEST_LIMITS = {
  maxInflatedBytes: TEST_CAP,
  inflateBudgetBytes: 64 * TEST_CAP,
  maxQueuedBytes: 64 * TEST_CAP,
  maxQueuedMessages: 1024,
};

// Compress bytes the way a WebSocket client does, then drop the 4-byte
// 0x00 0x00 0xff 0xff tail permessage-deflate2 appends back before inflating.
function compressFrame(buffer) {
  const compressed = zlib.deflateRawSync(buffer, {
    finishFlush: zlib.constants.Z_SYNC_FLUSH,
  });
  return compressed.subarray(0, compressed.length - 4);
}

// A payload that is tiny on the wire but inflates to inflatedBytes of zeroes.
function compressBomb(inflatedBytes) {
  const block = zlib.deflateRawSync(Buffer.alloc(64 * 1024), {
    finishFlush: zlib.constants.Z_FULL_FLUSH,
  });
  const blocks = Math.ceil(inflatedBytes / (64 * 1024));
  const all = Buffer.concat(Array(blocks).fill(block));
  return all.subarray(0, all.length - 4);
}

// A base zlib that records what the inflaters do, so a test can prove the guard
// stops inflation early instead of after the fact. `open` counts inflaters that
// permessage-deflate2 has not closed yet: one per message being inflated
// without context takeover.
function recordingZlib() {
  const stats = { inflatedBytes: 0, open: 0, peakOpen: 0 };
  const baseZlib = {
    createDeflateRaw: (options) => zlib.createDeflateRaw(options),
    createInflateRaw: (options) => {
      const stream = zlib.createInflateRaw(options);
      stats.open += 1;
      stats.peakOpen = Math.max(stats.peakOpen, stats.open);
      stream.on('data', (chunk) => {
        stats.inflatedBytes += chunk.length;
      });
      const close = stream.close.bind(stream);
      let closed = false;
      stream.close = (...args) => {
        if (!closed) stats.open -= 1;
        closed = true;
        return close(...args);
      };
      return stream;
    },
  };
  return { baseZlib, stats };
}

// Build the extension the way stream_server.js configures it. Sessions made
// from one extension stand for sockets of one process: they share its budget.
function makeExtension(limits = TEST_LIMITS) {
  const { baseZlib, stats } = recordingZlib();
  const extension = configureBoundedDeflate(
    permessageDeflate,
    { noContextTakeover: true },
    limits,
    baseZlib,
  );
  return { extension, stats };
}

function makeSession(extension, { noContextTakeover }) {
  const session = extension.createServerSession([
    noContextTakeover ? { client_no_context_takeover: true } : {},
  ]);
  session.generateResponse();
  return session;
}

function processMessage(session, data) {
  return new Promise((resolve) => {
    session.processIncomingMessage({ rsv1: true, data }, (error, message) => {
      resolve({ error, message });
    });
  });
}

// Let the inflaters' remaining callbacks run after a message has settled.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 100));
}

Tinytest.addAsync(
  'ddp-server/inflate_guard - a normal compressed message round-trips',
  async function (test) {
    const { extension } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: true });
    const original = Buffer.from(JSON.stringify({ msg: 'method', method: 'x' }));

    const { error, message } = await processMessage(
      session,
      compressFrame(original),
    );

    test.isNull(error, 'a valid message must not error');
    test.equal(
      message.data.toString(),
      original.toString(),
      'the decoded message must equal what was compressed',
    );
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - a large message round-trips under the default limits',
  async function (test) {
    const { extension } = makeExtension(readInflateLimits({}));
    const session = makeSession(extension, { noContextTakeover: true });
    const large = Buffer.alloc(60 * 1024 * 1024, 'a'); // just under ~64 MiB

    const { error, message } = await processMessage(session, compressFrame(large));

    test.isNull(error, 'a 60 MiB message must not error');
    test.isTrue(
      message && message.data.equals(large),
      'the 60 MiB message must decode in full',
    );
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - a decompression bomb is rejected before it fills memory',
  async function (test) {
    const { extension, stats } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: true });
    // Inflates to 32 MiB, far past the 256 KiB cap.
    const bomb = compressBomb(32 * 1024 * 1024);

    const { error } = await processMessage(session, bomb);

    test.isTrue(error instanceof Error, 'the bomb must be rejected with an error');
    // Without the guard the inflater produces the full 32 MiB. With it, output
    // stops near the cap (plus a little zlib buffering). 8 MiB sits well below
    // the bomb and well above any slack, so it tells the two apart cleanly.
    test.isTrue(
      stats.inflatedBytes < 8 * 1024 * 1024,
      'inflation must stop near the cap (produced ' + stats.inflatedBytes + ' bytes)',
    );
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - the cap is per message, not per connection',
  async function (test) {
    // With context takeover the inflater is reused across messages. The guard
    // must reset each message, so a connection can send many near-cap messages.
    const { extension } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: false });
    const nearCap = Buffer.alloc(200 * 1024, 'a'); // under the 256 KiB cap

    for (let i = 0; i < 3; i++) {
      const { error, message } = await processMessage(
        session,
        compressFrame(nearCap),
      );
      test.isNull(error, 'message ' + i + ' must not error');
      test.equal(
        message.data.length,
        nearCap.length,
        'message ' + i + ' must decode in full',
      );
    }
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - a socket inflates one message at a time without context takeover',
  async function (test) {
    // Without context takeover permessage-deflate2 gives every message its own
    // inflater, and websocket-extensions hands it every message on arrival.
    const { extension, stats } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: true });
    const messages = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      Buffer.alloc(200 * 1024, String(i)),
    );

    const results = await Promise.all(
      messages.map((m) => processMessage(session, compressFrame(m))),
    );

    results.forEach(({ error, message }, i) => {
      test.isNull(error, 'message ' + i + ' must not error');
      test.isTrue(
        message && message.data.equals(messages[i]),
        'message ' + i + ' must decode in full',
      );
    });
    test.equal(stats.peakOpen, 1, 'only one message may inflate at a time');
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - bombs sent at once on one socket inflate no further than one cap',
  async function (test) {
    const { extension, stats } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: true });
    const bomb = compressBomb(32 * 1024 * 1024);

    const results = await Promise.all(
      Array.from({ length: 8 }, () => processMessage(session, bomb)),
    );
    await settle();

    results.forEach(({ error }, i) => {
      test.isTrue(error instanceof Error, 'bomb ' + i + ' must be rejected');
    });
    // Run at once, eight bombs would each inflate to the cap. One at a time,
    // the first fails and the rest are rejected without inflating.
    test.isTrue(
      stats.inflatedBytes < 2 * TEST_CAP,
      'eight bombs must inflate less than two caps in all (produced ' +
        stats.inflatedBytes + ' bytes)',
    );
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - sockets share one inflate budget per process',
  async function (test) {
    // Four sockets each send a message under the per-message cap, together
    // well past the budget. Close to one message fits in the budget at a time.
    const cap = 1024 * 1024;
    const limits = {
      ...TEST_LIMITS,
      maxInflatedBytes: cap,
      inflateBudgetBytes: cap + 64 * 1024,
    };
    const { extension } = makeExtension(limits);
    const message = compressFrame(Buffer.alloc(cap - 24 * 1024, 'a'));

    const results = await Promise.all(
      [0, 1, 2, 3].map(() =>
        processMessage(makeSession(extension, { noContextTakeover: true }), message),
      ),
    );
    await settle();

    const rejected = results.filter(({ error }) => error);
    test.isTrue(rejected.length > 0, 'the budget must reject at least one message');
    rejected.forEach(({ error }) => {
      test.isTrue(
        /inflate budget/.test(error.message),
        'the rejection must name the budget (got ' + error.message + ')',
      );
      test.equal(error.type, 'policy_violation', 'the budget must close the socket with 1008');
    });

    // Every settled message gave its bytes back: the next message still fits.
    const after = await processMessage(
      makeSession(extension, { noContextTakeover: true }),
      message,
    );
    test.isNull(after.error, 'the budget must be released after messages settle');
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - a rejected message is not concatenated',
  async function (test) {
    // Concatenating the rejected chunks would copy up to the cap once more
    // after the message already failed.
    const bomb = compressBomb(32 * 1024 * 1024);
    const concat = Buffer.concat;
    let largeCopies = 0;
    Buffer.concat = function (list, length) {
      const result = concat.call(Buffer, list, length);
      if (result.length >= TEST_CAP / 2) largeCopies += 1;
      return result;
    };
    try {
      for (const noContextTakeover of [true, false]) {
        const { extension } = makeExtension();
        const session = makeSession(extension, { noContextTakeover });
        const { error } = await processMessage(session, bomb);
        await settle();
        test.isTrue(error instanceof Error, 'the bomb must be rejected');
      }
    } finally {
      Buffer.concat = concat;
    }
    test.equal(largeCopies, 0, 'no rejected message may be concatenated');
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - after a rejection a context-takeover socket fails, not empties, the next message',
  async function (test) {
    const { extension } = makeExtension();
    const session = makeSession(extension, { noContextTakeover: false });
    await processMessage(session, compressBomb(32 * 1024 * 1024));
    await settle();

    const { error, message } = await processMessage(
      session,
      compressFrame(Buffer.from('{"msg":"ping"}')),
    );

    test.isTrue(error instanceof Error, 'the next message must be rejected');
    test.isFalse(message, 'the next message must not arrive as empty data');
  },
);

// Hands every message to the session at once, as websocket-extensions does
// for messages that arrive in one read. Inflation is asynchronous, so the
// first message is still inflating while the rest wait behind it.
function sendAtOnce(session, messages) {
  const settled = [];
  const results = messages.map(
    (message, i) =>
      new Promise((resolve) => {
        session.processIncomingMessage(message, (error, result) => {
          settled.push(i);
          resolve({ error, message: result });
        });
      }),
  );
  return Promise.all(results).then((all) => ({ results: all, settled }));
}

Tinytest.addAsync(
  'ddp-server/inflate_guard - messages waiting behind a busy inflater stay within the queue limits',
  async function (test) {
    const limits = { ...TEST_LIMITS, maxQueuedMessages: 4, maxQueuedBytes: 64 * 1024 };
    const { extension } = makeExtension(limits);
    const compressed = (bytes) => ({ rsv1: true, data: compressFrame(bytes) });
    const head = () => compressed(Buffer.alloc(200 * 1024, 'h'));
    const ping = () => compressed(Buffer.from('{"msg":"ping"}'));
    const plainPing = () => ({ rsv1: false, data: Buffer.from('{"msg":"ping"}') });
    const socket = () => makeSession(extension, { noContextTakeover: true });

    const within = await sendAtOnce(socket(), [head(), ping(), ping(), ping(), ping()]);
    within.results.forEach(({ error }, i) => {
      test.isNull(error, 'message ' + i + ' within the queue limits must not error');
    });

    const overflows = [
      ['messages', /queue message limit/, [1, 2, 3, 4, 5].map(ping)],
      // websocket-extensions holds uncompressed messages behind the busy one
      // too, to deliver them in order.
      ['uncompressed messages', /queue message limit/, [1, 2, 3, 4, 5].map(plainPing)],
      [
        'bytes',
        /queue byte limit/,
        [1, 2].map(() => compressed(crypto.randomBytes(40 * 1024))),
      ],
    ];
    for (const [what, reason, waiting] of overflows) {
      const { results, settled } = await sendAtOnce(socket(), [head(), ...waiting]);
      test.isNull(results[0].error, what + ': the message being inflated must arrive');
      results.slice(1).forEach(({ error }, i) => {
        test.matches(
          error ? error.message : 'no error',
          reason,
          what + ': waiting message ' + i + ' must fail with the queue limit',
        );
      });
      test.equal(
        settled[settled.length - 1],
        0,
        what + ': waiting messages must be released while the inflater is busy',
      );
    }
  },
);

Tinytest.addAsync(
  'ddp-server/inflate_guard - a full queue of uncompressed messages drains in order',
  async function (test) {
    // Uncompressed messages settle synchronously once the busy message is done.
    const limits = readInflateLimits({});
    const { extension } = makeExtension(limits);
    const session = makeSession(extension, { noContextTakeover: true });
    const plain = Array.from({ length: limits.maxQueuedMessages }, (_, i) => ({
      rsv1: false,
      data: Buffer.from(String(i)),
    }));

    const { results, settled } = await sendAtOnce(session, [
      { rsv1: true, data: compressFrame(Buffer.alloc(200 * 1024, 'h')) },
      ...plain,
    ]);

    test.equal(results.filter(({ error }) => error).length, 0, 'no message may error');
    test.isTrue(
      settled.every((index, position) => index === position),
      'messages must arrive in the order they were sent',
    );
  },
);

Tinytest.add(
  'ddp-server/inflate_guard - limits come from the environment',
  function (test) {
    // The queue limits follow SERVER_WEBSOCKET_MAX_INFLATED_BYTES: that many
    // bytes, and one message per KiB of it.
    test.equal(readInflateLimits({}), {
      maxInflatedBytes: DEFAULT_MAX_INFLATED_BYTES,
      inflateBudgetBytes: DEFAULT_INFLATE_BUDGET_BYTES,
      maxQueuedBytes: DEFAULT_MAX_INFLATED_BYTES,
      maxQueuedMessages: 65536,
    });
    test.equal(
      readInflateLimits({
        SERVER_WEBSOCKET_MAX_INFLATED_BYTES: '1048576',
        SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES: '8388608',
      }),
      {
        maxInflatedBytes: 1048576,
        inflateBudgetBytes: 8388608,
        maxQueuedBytes: 1048576,
        maxQueuedMessages: 1024,
      },
    );
    ['0', '-1', '1.5', 'lots'].forEach((value) => {
      test.throws(
        () => readInflateLimits({ SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES: value }),
        /SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES/,
      );
    });
  },
);

// The server wires the guard into sockjs's WebSocket endpoint. A client that
// negotiates client_no_context_takeover and goes past a default limit must
// have its socket closed with that limit's code. Releases without transport
// selection run sockjs only and leave DDP_TRANSPORT unset.
const compressedSockJS =
  (__meteor_runtime_config__.DDP_TRANSPORT || 'sockjs') === 'sockjs' &&
  !process.env.DISABLE_WEBSOCKETS &&
  !process.env.SERVER_WEBSOCKET_COMPRESSION;

// Opens a compressed WebSocket to the server's sockjs endpoint, writes
// `frames` in one go, and resolves with the server's close frame.
function closeAfterSending(frames) {
  // ddp-server loads webapp. Not every release's onTest uses it directly.
  const { httpServer } = Package.webapp.WebApp;
  const socket = net.connect(httpServer.address().port, '127.0.0.1');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no close frame')), 10000);
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    socket.on('error', reject);
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      if (!upgraded) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffer.subarray(0, end).toString();
        if (!/permessage-deflate/i.test(head)) {
          reject(new Error('compression was not negotiated: ' + head));
          return;
        }
        upgraded = true;
        buffer = buffer.subarray(end + 4);
        socket.write(Buffer.concat(frames));
      }
      // Server frames are unmasked. Skip to the close frame (opcode 8).
      while (buffer.length >= 2) {
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) [length, offset] = [buffer.readUInt16BE(2), 4];
        if (length === 127) [length, offset] = [Number(buffer.readBigUInt64BE(2)), 10];
        if (buffer.length < offset + length) return;
        if ((buffer[0] & 0x0f) === 8) {
          clearTimeout(timer);
          resolve({
            code: buffer.readUInt16BE(offset),
            reason: buffer.subarray(offset + 2, offset + length).toString(),
          });
        }
        buffer = buffer.subarray(offset + length);
      }
    });
    socket.write(
      'GET ' + (__meteor_runtime_config__.ROOT_URL_PATH_PREFIX || '') +
        '/sockjs/websocket HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover\r\n\r\n',
    );
  }).finally(() => socket.destroy());
}

if (compressedSockJS) {
  Tinytest.addAsync(
    'ddp-server/inflate_guard - the sockjs endpoint closes a socket that sends bombs',
    async function (test) {
      const bomb = maskedFrame(compressBomb(80 * 1024 * 1024));
      const close = await closeAfterSending([bomb, bomb, bomb, bomb]);
      test.equal(close.code, 1009, 'the server must close with message too big');
      test.matches(close.reason, /maximum size/, 'the reason must name the limit');
    },
  );

  Tinytest.addAsync(
    'ddp-server/inflate_guard - the sockjs endpoint closes a socket whose queue overflows',
    async function (test) {
      // A valid near-cap message keeps the socket's inflater busy while small
      // messages arrive behind it, twice the default queue message limit.
      const busy = maskedFrame(compressFrame(Buffer.alloc(60 * 1024 * 1024, 'a')));
      const ping = maskedFrame(compressFrame(Buffer.from('{"msg":"ping"}')));

      const close = await closeAfterSending([busy, ...Array(2 * 65536).fill(ping)]);

      test.equal(close.code, 1008, 'the server must close with a policy violation');
      test.matches(close.reason, /queue message limit/, 'the reason must name the limit');
    },
  );
}

// A masked, compressed (RSV1) text frame, as a client sends it.
function maskedFrame(payload) {
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0xc1, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.from([0xc1, 0x80 | 126, 0, 0]);
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0xc1;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}
