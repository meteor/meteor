// Options that will be populated below and then passed to makeInstaller.
var makeInstallerOptions = {};

// RegExp matching strings that don't start with a `.` or a `/`.
var topLevelIdPattern = /^[^./]/;

// This function will be called whenever a module identifier that hasn't
// been installed is required. For backwards compatibility, and so that we
// can require binary dependencies on the server, we implement the
// fallback in terms of Npm.require.
makeInstallerOptions.fallback = function (id, parentId, error) {
  // For simplicity, we honor only top-level module identifiers here.
  // We could try to honor relative and absolute module identifiers by
  // somehow combining `id` with `dir`, but we'd have to be really careful
  // that the resulting modules were located in a known directory (not
  // some arbitrary location on the file system), and we only really need
  // the fallback for dependencies installed in node_modules directories.
  if (topLevelIdPattern.test(id)) {
    if (id && id.startsWith('meteor/')) {
      const [meteorPrefix, packageName] = id.split('/', 2);
      throw new Error(
        `Cannot find package "${packageName}". ` +
        `Try "meteor add ${packageName}".`
      );
    }
    if (typeof Npm === "object" &&
        typeof Npm.require === "function") {
      return Npm.require(id, error);
    }
  }
  verifyErrors(id, parentId, error);
  throw error;
};

makeInstallerOptions.fallback.resolve = function (id, parentId, error) {
  if (topLevelIdPattern.test(id)) {
    // Allow any top-level identifier to resolve to itself on the server,
    // so that makeInstallerOptions.fallback has a chance to handle it.
    return id;
  }

  throw error;
};

meteorInstall = makeInstaller(makeInstallerOptions);
var Module = meteorInstall.Module;

Module.prototype.useNode = function () {
  if (typeof npmRequire !== "function") {
    // Can't use Node if npmRequire is not defined.
    throw new Error('npmRequire must be defined to use useNode');
  }

  try {
    npmRequire.resolve(this.id);
  } catch (e) {
    throw new Error(
      `Cannot find module "${this.id}". ` +
      `Try installing the npm package or make sure it is not a devDependency.`
    );
  }

  // See tools/static-assets/server/npm-require.js for the implementation
  // of npmRequire. Node can require() ESM modules (Node 22.12+), unless
  // they or their dependencies use top-level await.
  try {
    this.exports = npmRequire(this.id);
  } catch (error) {
    if (! canImportAsync(this, error)) {
      throw error;
    }

    importAsync(this);
  }
};

function canImportAsync(module, error) {
  return !! error &&
    error.code === "ERR_REQUIRE_ASYNC_MODULE" &&
    typeof npmRequire.import === "function" &&
    // Defined by the Reify runtime (see packages/modules/reify.js).
    typeof module.wrapAsync === "function";
}

// Evaluates an ESM module that cannot be loaded with require() because of
// top-level await by importing it natively, and makes the module async, as
// Reify does for bundled modules that use top-level await, so modules that
// import it wait for its evaluation to finish (issue #14784).
function importAsync(module) {
  module.wrapAsync(async function (module, waitForDeps, finish) {
    try {
      // This module has no dependencies, but waitForDeps must be called
      // before awaiting anything, to mark the module as async.
      waitForDeps();
      copyNamespace(await npmRequire.import(module.id), module.exports);
      finish();
    } catch (error) {
      finish(error);
    }
  }, { self: module, async: true });
}

// Exposes the exports of an ESM namespace object with live getters, as on
// the object require() returns for ESM modules. module.exports is updated
// in place, since importers may already hold a reference to it.
function copyNamespace(namespace, exports) {
  const names = Object.keys(namespace);

  if (names.includes("default") && ! names.includes("__esModule")) {
    Object.defineProperty(exports, "__esModule", { value: true });
  }

  names.forEach(function (name) {
    Object.defineProperty(exports, name, {
      enumerable: true,
      get: function () {
        return namespace[name];
      },
    });
  });
}
