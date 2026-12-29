// Loads core Meteor packages into plain Node so their hot paths can be
// benchmarked without building an app.
//
// Meteor's linker gives each package a scope that holds its exports and the
// exports of the packages it uses. Here those package scopes are emulated with
// globals: every name a package exports, or assigns at package scope, lives on
// globalThis. Packages written as ES modules are imported natively; the module
// hooks below resolve their `meteor/*` and extensionless imports the way
// Meteor's bundler does. Packages that use `api.addFiles` without modules, or
// CommonJS, run through `runLegacyFiles`.
//
// Import this module before any package code. The environment is client-like
// (`Meteor.isClient`), so LocalCollection uses the synchronous queue and the
// synchronous insert/update/find API.

import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const packagesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../packages",
);

const packagesURL = pathToFileURL(packagesDir + path.sep).href;

// Main modules for the `meteor/<name>` imports found in the loaded packages.
const meteorImports = {
  "meteor/meteor": new URL("./meteor-stub.js", import.meta.url).href,
  "meteor/ejson": new URL("ejson/ejson.js", packagesURL).href,
  "meteor/random": new URL("random/main_server.js", packagesURL).href,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(meteorImports, specifier)) {
      return { url: meteorImports[specifier], shortCircuit: true };
    }
    if (
      context.parentURL?.startsWith(packagesURL) &&
      specifier.startsWith(".") &&
      !path.extname(specifier)
    ) {
      return nextResolve(`${specifier}.js`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    // Meteor compiles every imported package file as an ES module, even
    // without a "type" field; runLegacyFiles requires the CommonJS ones.
    if (url.startsWith(packagesURL) && context.conditions?.includes("import")) {
      return { ...nextLoad(url, { ...context, format: "module" }), format: "module" };
    }
    return nextLoad(url, context);
  },
});

// ES modules run in strict mode, so a package-scope assignment such as
// `Minimongo = {...}` throws unless the name already exists.
const packageScopeNames = [
  "Base64",
  "ConstraintSolver",
  "DDPCommon",
  "Deps",
  "DiffSequence",
  "EJSON",
  "GeoJSON",
  "IdMap",
  "LocalCollection",
  "Logic",
  "Match",
  "Minimongo",
  "MiniSat",
  "MinimongoError",
  "MinimongoTest",
  "MongoID",
  "OrderedDict",
  "PackageVersion",
  "Random",
  "Tracker",
  "check",
];
for (const name of packageScopeNames) {
  if (!(name in globalThis)) globalThis[name] = undefined;
}

globalThis.Package = {};

globalThis.Meteor = {
  isClient: true,
  isServer: false,
  isCordova: false,
  isModern: true,
  isProduction: true,
  isDevelopment: false,
  settings: { public: {} },
};

// Runs package files that rely on sloppy-mode package-scope assignments
// (`Logic = {}`), or on CommonJS `module`/`exports`. Each file gets its own
// module, like files of a Meteor package do. Relative requires resolve next to
// the file; npm dependencies (Npm.depends) resolve from this directory.
// Returns the `module.exports` of the last file.
export function runLegacyFiles(packageName, files) {
  let module;
  for (const file of files) {
    const filename = path.join(packagesDir, packageName, file);
    const requireRelative = createRequire(filename);
    const requireFromFile = (id) =>
      id.startsWith(".") ? requireRelative(id) : require(id);
    module = { exports: {} };
    const source = fs.readFileSync(filename, "utf8");
    const wrapper = vm.runInThisContext(
      `(function (require, Npm, module, exports) {${source}\n})`,
      { filename },
    );
    wrapper.call(
      globalThis,
      requireFromFile,
      { require: requireFromFile },
      module,
      module.exports,
    );
  }
  return module.exports;
}

// The client files of the meteor package, in its package.js order.
runLegacyFiles("meteor", [
  "helpers.js",
  "timers.js",
  "errors.js",
  "async_helpers.js",
  "fiber_stubs_client.js",
  "asl-helpers-client.js",
  "debug.js",
  "dynamics_browser.js",
]);
runLegacyFiles("tracker", ["tracker.js"]);

const { Base64 } = await import("../../packages/base64/base64.js");
globalThis.Base64 = Base64;

const { EJSON } = await import("../../packages/ejson/ejson.js");
globalThis.EJSON = EJSON;

const { Random } = await import("../../packages/random/main_server.js");
globalThis.Random = Random;

const { MongoID } = await import("../../packages/mongo-id/id.js");
globalThis.MongoID = MongoID;

const { IdMap } = await import("../../packages/id-map/id-map.js");
globalThis.IdMap = IdMap;

const { OrderedDict } = await import("../../packages/ordered-dict/ordered_dict.js");
globalThis.OrderedDict = OrderedDict;

const { DiffSequence } = await import("../../packages/diff-sequence/diff.js");
globalThis.DiffSequence = DiffSequence;

const { check, Match } = await import("../../packages/check/match.js");
globalThis.check = check;
globalThis.Match = Match;

globalThis.GeoJSON = runLegacyFiles("geojson-utils", ["geojson-utils.js"]);

// The server entry point also adds the Matcher/Sorter helpers that the oplog
// observe driver uses.
await import("../../packages/minimongo/minimongo_server.js");

globalThis.DDPCommon = {};
await import("../../packages/ddp-common/utils.js");
await import("../../packages/ddp-common/random_stream.js");

globalThis.PackageVersion = runLegacyFiles("package-version-parser", [
  "package-version-parser.js",
]);

runLegacyFiles("logic-solver", [
  "minisat.js",
  "minisat_wrapper.js",
  "types.js",
  "logic.js",
  "optimize.js",
]);

runLegacyFiles("constraint-solver", [
  "datatypes.js",
  "catalog-cache.js",
  "catalog-loader.js",
  "constraint-solver-input.js",
  "version-pricer.js",
  "solver.js",
  "constraint-solver.js",
]);

