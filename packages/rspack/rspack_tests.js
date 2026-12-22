import { FILE_ROLE } from "./lib/constants";
import { getBuildFileContent } from "./lib/build-context";
import {
  RSPACK_EXTENSIONS_TO_IGNORE,
  getRspackFileExtensionsToIgnore,
} from "./lib/file-extensions";
import { rewriteRspackStylesheetLinks } from "./lib/stylesheet-links";

Tinytest.add("rspack - file extensions - default ownership is bounded and complete", (test) => {
  test.equal(RSPACK_EXTENSIONS_TO_IGNORE, [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".json",
    ".wasm",
    ".css",
  ]);

  test.equal(
    new Set(RSPACK_EXTENSIONS_TO_IGNORE).size,
    RSPACK_EXTENSIONS_TO_IGNORE.length,
    "the static list should not contain duplicates",
  );

  RSPACK_EXTENSIONS_TO_IGNORE.forEach((extension) => {
    test.matches(extension, /^\.[a-z0-9]+$/, `invalid extension: ${extension}`);
  });
});

Tinytest.add("rspack - file extensions - optional compiler formats remain visible", (test) => {
  const extensions = getRspackFileExtensionsToIgnore();

  [
    ".html",
    ".less",
    ".scss",
    ".sass",
    ".styl",
    ".coffee",
    ".vue",
    ".svelte",
    ".graphql",
    ".pug",
  ].forEach((extension) => {
    test.isFalse(
      extensions.includes(extension),
      `${extension} requires an explicit ownership signal`,
    );
  });
});

Tinytest.add("rspack - file extensions - returns a fresh deterministic list", (test) => {
  const first = getRspackFileExtensionsToIgnore();
  first.push(".mutated");

  const second = getRspackFileExtensionsToIgnore();
  test.equal(second, RSPACK_EXTENSIONS_TO_IGNORE);
  test.isFalse(second.includes(".mutated"));
  test.isFalse(RSPACK_EXTENSIONS_TO_IGNORE.includes(".mutated"));
});

Tinytest.add(
  "rspack - build-context - test-mode server imports and awaits its bundle",
  function (test) {
    // When isTest + isServer + isDevelopment + role=run, the server-meteor.js
    // scaffold must keep the dependency visible to Meteor's linker and wait
    // for the Promise exported by a bundle with TLA.
    var content = getBuildFileContent({
      isTest: true,
      isTestFullApp: true,
      isServer: true,
      isDevelopment: true,
      role: FILE_ROLE.run,
      outputFile: "server-rspack.js",
    });

    test.isTrue(
      content.includes(
        "import __rspackBundle from './server-rspack.js'",
      ),
      "test-mode server link must import the Rspack bundle",
    );

    test.isFalse(
      content.includes("var __rspackBundle = require"),
      "test-mode server link must not use the require+await pattern (it gets stripped by the linker)",
    );
    test.isTrue(
      content.includes("await Promise.resolve(__rspackBundle)"),
      "test-mode server must wait for the async Rspack bundle",
    );
  },
);

Tinytest.add(
  "rspack - build-context - development server waits for its Node-loaded bundle",
  function (test) {
    var content = getBuildFileContent({
      isTest: false,
      isServer: true,
      isDevelopment: true,
      role: FILE_ROLE.run,
      entryFile: "server/main.js",
      outputFile: "server-rspack.cjs",
    });

    test.isTrue(
      content.includes("__rspackServerModule.load(__rspackServerBundlePath)"),
      "development server must load its Rspack bundle with Node",
    );
    test.isTrue(
      content.includes("await Promise.resolve(__rspackServerModule.exports)"),
      "development server must wait for the async Rspack bundle",
    );
  },
);

Tinytest.add(
  "rspack - build-context - production server preserves require+await for TLA",
  function (test) {
    var content = getBuildFileContent({
      isTest: false,
      isServer: true,
      isProduction: true,
      role: FILE_ROLE.run,
      entryFile: "server/main.js",
      outputFile: "server-rspack.js",
    });

    test.isTrue(
      content.includes(
        "var __rspackBundle = require('./server-rspack.js')",
      ),
      "production server must keep registering its Rspack bundle as an async dependency",
    );
    test.isTrue(
      content.includes("await Promise.resolve(__rspackBundle)"),
      "production server must wait for the async Rspack bundle",
    );
  },
);

Tinytest.add("rspack - stylesheet links - emitted stylesheets use the bundled URL hook", (test) => {
  const cdn = (url) => `https://cdn.example.com${url}`;
  const head = [
    '<meta charset="utf-8">',
    '<link href="/build-chunks/main.e0c7b70c.css" rel="stylesheet">',
    '<link rel="stylesheet" href="/build-chunks/web.browser.legacy/main.1a2b.css">',
  ].join("\n");

  test.equal(rewriteRspackStylesheetLinks(head, "build-chunks", cdn), [
    '<meta charset="utf-8">',
    '<link href="https://cdn.example.com/build-chunks/main.e0c7b70c.css" rel="stylesheet">',
    '<link rel="stylesheet" href="https://cdn.example.com/build-chunks/web.browser.legacy/main.1a2b.css">',
  ].join("\n"));
});

Tinytest.add("rspack - stylesheet links - other links keep their URLs", (test) => {
  const head = [
    // Written by the app.
    '<link rel="stylesheet" href="/fonts/icons.css">',
    '<link rel="stylesheet" href="/build-chunks-of-mine/theme.css">',
    // Not a stylesheet.
    '<link rel="icon" href="/build-chunks/favicon.ico">',
    // Already absolute because of a custom output.publicPath.
    '<link href="https://assets.example.com/build-chunks/main.css" rel="stylesheet">',
    // Commented out.
    '<!-- <link href="/build-chunks/old.css" rel="stylesheet"> -->',
  ].join("\n");

  test.equal(
    rewriteRspackStylesheetLinks(head, "build-chunks", () => "/rewritten.css"),
    head,
  );
});

Tinytest.add("rspack - stylesheet links - hook sees the real URL and its result is escaped", (test) => {
  const seen = [];
  const head = rewriteRspackStylesheetLinks(
    '<link href="/build-chunks/a&amp;b.css" rel="stylesheet">',
    "build-chunks",
    (url) => {
      seen.push(url);
      return `${url}?v="1"&x=$&`;
    },
  );

  test.equal(seen, ["/build-chunks/a&b.css"]);
  test.equal(
    head,
    '<link href="/build-chunks/a&amp;b.css?v=&quot;1&quot;&amp;x=$&amp;" rel="stylesheet">',
  );
});
