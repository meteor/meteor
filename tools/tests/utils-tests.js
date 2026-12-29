var selftest = require('../tool-testing/selftest.js');
var utils = require('../utils/utils.js');

var files = require('../fs/files');

import assert from 'node:assert/strict';
import { randomBytes } from 'crypto';
import { createServer } from 'http';
import httpHelpers from '../utils/http-helpers';

selftest.define('subset generator', async function () {
  var out = [];
  utils.generateSubsetsOfIncreasingSize(['a', 'b', 'c'], function (x) {
    out.push(x);
  });
  await selftest.expectEqual(out, [
    [],
    [ 'a' ],
    [ 'b' ],
    [ 'c' ],
    [ 'a', 'b' ],
    [ 'a', 'c' ],
    [ 'b', 'c' ],
    [ 'a', 'b', 'c' ]
  ]);
  out = [];
  utils.generateSubsetsOfIncreasingSize(['a', 'b', 'c'], function (x) {
    out.push(x);
    if (x[1] === 'c') {
      // stop iterating
      return true;
    }
  });
  await selftest.expectEqual(out, [
    [],
    [ 'a' ],
    [ 'b' ],
    [ 'c' ],
    [ 'a', 'b' ],
    [ 'a', 'c' ]
  ]);
});

selftest.define("url has scheme", async function () {
  // URL scheme must start with a letter, and then can be followed by
  // any number of alphanumerics, +, -, . RFC 2396 Appendix A.
  await selftest.expectEqual(utils.hasScheme("http://example.com"), true);
  await selftest.expectEqual(utils.hasScheme("https://example.com"), true);
  await selftest.expectEqual(utils.hasScheme("ddp://example.com"), true);
  await selftest.expectEqual(utils.hasScheme("http://example.com:80"), true);
  await selftest.expectEqual(utils.hasScheme("https://example.com:443"), true);
  await selftest.expectEqual(utils.hasScheme("ddp://example.com:443"), true);
  await selftest.expectEqual(utils.hasScheme("ddp://example"), true);
  await selftest.expectEqual(utils.hasScheme("ddp://"), true);
  await selftest.expectEqual(utils.hasScheme("example.comhttp://"), true);
  await selftest.expectEqual(utils.hasScheme("example+com+http://"), true);
  await selftest.expectEqual(utils.hasScheme("example-com+http://"), true);

  await selftest.expectEqual(utils.hasScheme("example"), false);
  await selftest.expectEqual(utils.hasScheme("example.com"), false);
  await selftest.expectEqual(utils.hasScheme("example.com:443"), false);
  await selftest.expectEqual(utils.hasScheme("http:/example"), false);
  await selftest.expectEqual(utils.hasScheme("http:example"), false);
  await selftest.expectEqual(utils.hasScheme("example_com+http://"), false);
});


selftest.define("isNpmUrl", function () {
    selftest.expectTrue(utils.isNpmUrl("https://github.com/caolan/async/archive/v2.3.0.tar.gz"));
    selftest.expectTrue(utils.isNpmUrl("http://github.com/caolan/async/archive/v2.3.0.tar.gz"));
    selftest.expectTrue(utils.isNpmUrl("git://github.com/foo/bar"));
    selftest.expectTrue(utils.isNpmUrl("git+ssh://github.com/foo/bar"));
    selftest.expectTrue(utils.isNpmUrl("git+http://github.com/foo/bar"));
    selftest.expectTrue(utils.isNpmUrl("git+https://github.com/foo/bar"));
});

selftest.define("parse url", async function () {
  await selftest.expectEqual(utils.parseUrl("http://localhost:3000"), {
    hostname: "localhost",
    port: "3000",
    protocol: "http"
  });
  await selftest.expectEqual(utils.parseUrl("https://localhost:3000"), {
    hostname: "localhost",
    port: "3000",
    protocol: "https"
  });
  await selftest.expectEqual(utils.parseUrl("localhost:3000"), {
    hostname: "localhost",
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("3000"), {
    hostname: undefined,
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("3000example.com:3000"), {
    hostname: "3000example.com",
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("http://example.com:3000"), {
    hostname: "example.com",
    port: "3000",
    protocol: "http"
  });
  await selftest.expectEqual(utils.parseUrl("https://example.com:3000"), {
    hostname: "example.com",
    port: "3000",
    protocol: "https"
  });
  await selftest.expectEqual(utils.parseUrl("example.com:3000"), {
    hostname: "example.com",
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("127.0.0.1:3000"), {
    hostname: "127.0.0.1",
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("[::]:3000"), {
    hostname: "::",
    port: "3000",
    protocol: undefined
  });
  await selftest.expectEqual(utils.parseUrl("http://[::]:3000"), {
    hostname: "::",
    port: "3000",
    protocol: "http"
  });
  await selftest.expectEqual(utils.parseUrl("https://[::]:3000"), {
    hostname: "::",
    port: "3000",
    protocol: "https"
  });
  await selftest.expectEqual(utils.parseUrl("[0000:0000:0000:0000:0000:0000:0000:0001]:3000"), {
    hostname: "0000:0000:0000:0000:0000:0000:0000:0001",
    port: "3000",
    protocol: undefined
  });

  // tests for defaults
  await selftest.expectEqual(utils.parseUrl("http://example.com:3000", {
    hostname: "foo.com",
    port: "4000",
    protocol: "https"
  }), {
    hostname: "example.com",
    port: "3000",
    protocol: "http"
  });
  await selftest.expectEqual(utils.parseUrl("example.com:3000", {
    port: "4000",
    protocol: "https"
  }), {
    hostname: "example.com",
    port: "3000",
    protocol: "https"
  });
  await selftest.expectEqual(utils.parseUrl("3000", {
    port: "4000",
    protocol: "https",
    hostname: "example.com"
  }), {
    hostname: "example.com",
    port: "3000",
    protocol: "https"
  });
});

// Runs fn against a local server and returns the Range header of each request.
async function requestedRanges(handler, fn) {
  const ranges = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range);
    handler(req, res, ranges.length);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await fn(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  return ranges;
}

// Sends the first 100 KiB of a response, then closes the connection.
function interrupt(res, bytes) {
  res.writeHead(res.statusCode, { "Content-Length": bytes.length });
  res.write(bytes.subarray(0, 100 * 1024), () => res.socket.end());
}

// The part of body that the Range header of a request asks for.
function requestedPart(req, res, body) {
  const { range } = req.headers;
  res.statusCode = range ? 206 : 200;
  return body.subarray(range ? Number(/^bytes=(\d+)-$/.exec(range)[1]) : 0);
}

selftest.define("resume downloads", async function () {
  const body = randomBytes(300 * 1024);
  let downloaded;

  const ranges = await requestedRanges((req, res, count) => {
    const rest = requestedPart(req, res, body);
    if (count <= 2) {
      interrupt(res, rest);
    } else {
      res.end(rest);
    }
  }, async url => {
    downloaded = await httpHelpers.getUrlWithResuming({
      url,
      encoding: null,
      retryDelaySecs: 0,
    });
  });

  await selftest.expectEqual(ranges.length, 3);
  selftest.expectTrue(ranges[0] === undefined);
  selftest.expectTrue(/^bytes=[1-9]\d*-$/.test(ranges[1]));
  selftest.expectTrue(/^bytes=[1-9]\d*-$/.test(ranges[2]));
  selftest.expectTrue(downloaded.equals(body));
});

selftest.define("resume downloads - server ignores Range", async function () {
  const body = randomBytes(300 * 1024);
  let downloaded;

  const ranges = await requestedRanges((req, res, count) => {
    if (count === 1) {
      interrupt(res, body);
    } else {
      res.end(body);
    }
  }, async url => {
    downloaded = await httpHelpers.getUrlWithResuming({
      url,
      encoding: null,
      retryDelaySecs: 0,
    });
  });

  await selftest.expectEqual(ranges.length, 2);
  selftest.expectTrue(downloaded.equals(body));
});

selftest.define("resume downloads - full-body retry drops before any byte", async function () {
  const body = randomBytes(300 * 1024);
  let downloaded;

  const ranges = await requestedRanges((req, res, count) => {
    if (count === 1) {
      interrupt(res, body);
    } else if (count === 2) {
      res.writeHead(200, { "Content-Length": body.length });
      res.flushHeaders();
      res.socket.end();
    } else {
      res.end(requestedPart(req, res, body));
    }
  }, async url => {
    downloaded = await httpHelpers.getUrlWithResuming({
      url,
      encoding: null,
      retryDelaySecs: 0,
    });
  });

  await selftest.expectEqual(ranges.length, 3);
  selftest.expectTrue(/^bytes=[1-9]\d*-$/.test(ranges[1]));
  selftest.expectTrue(ranges[2] === undefined);
  selftest.expectTrue(downloaded.equals(body));
});

selftest.define("resume downloads - attempts run out", async function () {
  const ranges = await requestedRanges(req => {
    req.socket.destroy();
  }, async url => {
    await assert.rejects(
      httpHelpers.getUrlWithResuming({ url, maxAttempts: 2, retryDelaySecs: 0 }),
      files.OfflineError
    );
  });

  await selftest.expectEqual(ranges.length, 2);
});
