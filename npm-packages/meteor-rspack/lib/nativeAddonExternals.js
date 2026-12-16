const fs = require('fs');
const path = require('path');

/**
 * Externalize npm packages that ship compiled native addons.
 *
 * Rspack cannot parse `.node` binaries ("Module parse failed: JavaScript
 * parse error: Unexpected character ...") and cannot statically resolve the
 * dynamic lookups used by helpers such as `bindings` or `node-gyp-build`
 * ("Module not found: Can't resolve './build/Release/...'"). Since
 * `node_modules` is present at server runtime, these packages can always be
 * loaded with a plain `require` instead of being bundled, so on the server we
 * externalize them as commonjs.
 */

// Runtime loaders that strongly indicate a package can load native code.
// Header-only build dependencies such as nan and node-addon-api are excluded
// because their presence alone does not make the consuming package native.
const NATIVE_RUNTIME_LOADER_DEPENDENCIES = [
  'bindings',
  'node-gyp-build',
  'node-pre-gyp',
  '@mapbox/node-pre-gyp',
];

/**
 * Extract the npm package name from a bare request
 * (`@scope/name/sub/path` -> `@scope/name`, `name/sub/path` -> `name`)
 * @param {string} request - Bare module request
 * @returns {string|null} - Package name or null if it cannot be determined
 */
function getPackageName(request) {
  const parts = request.split('/');
  if (request.startsWith('@')) {
    return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  }
  return parts[0] || null;
}

function isPathWithin(candidate, parent) {
  if (!candidate || !parent) return false;
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

/**
 * Determine whether an installed package request was explicitly forced back
 * through Rspack. Conditions can select the resolved resource or the package.
 * @param {import('@rspack/core').RuleSetConditions} conditions
 * @param {{ request: string; packageName: string; packageDir: string; resourcePath?: string }} details
 * @returns {boolean}
 */
function shouldForceBundle(conditions, details) {
  if (!conditions.length) return false;

  const { request, packageName, packageDir, resourcePath } = details;
  const pathCandidates = [...new Set([resourcePath, packageDir].filter(Boolean))];
  const candidates = [...pathCandidates, request, packageName];

  function matchesResource(condition, resource) {
    if (typeof condition === 'string') return resource.startsWith(condition);
    if (typeof condition === 'function') return condition(resource);
    if (condition instanceof RegExp) {
      condition.lastIndex = 0;
      return condition.test(resource);
    }
    const matches = child => matchesResource(child, resource);
    if (Array.isArray(condition)) return condition.some(matches);
    return (!condition.and || condition.and.every(matches)) &&
      (!condition.or || condition.or.some(matches)) &&
      (!Object.hasOwn(condition, 'not') || !matches(condition.not));
  }

  return conditions.some(condition => {
    if (typeof condition === 'string') {
      return condition === packageName || request === condition ||
        request.startsWith(`${condition}/`) ||
        pathCandidates.some(candidate => isPathWithin(candidate, condition));
    }
    if (typeof condition === 'function' || condition instanceof RegExp) {
      return candidates.some(candidate => matchesResource(condition, candidate));
    }
    // A logical condition tests one resource throughout the expression.
    // Testing "not" separately on the bare name could undo a file exclusion.
    return matchesResource(condition, resourcePath || packageDir || request);
  });
}

/**
 * Locate a package directory by walking up from the issuer context and
 * checking `<dir>/node_modules/<pkgName>/package.json` at each level.
 * @param {string} context - Directory of the issuing module
 * @param {string} packageName - npm package name
 * @returns {string|null} - Absolute package directory or null
 */
function findPackageDir(context, packageName) {
  if (!context) {
    return null;
  }

  let dir = context;
  while (true) {
    const candidate = path.join(dir, 'node_modules', packageName);
    try {
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        return candidate;
      }
    } catch (error) {
      // Ignore fs errors and keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return null;
}

/**
 * Check whether a directory contains a `*.node` file.
 * @param {string} dir - Directory to scan
 * @param {Object} [options]
 * @param {boolean} [options.recursive=false] - Scan child directories
 * @param {number} [options.maxEntries=10000] - Bound synchronous work
 * @returns {boolean}
 */
function hasDotNodeFile(dir, options = {}) {
  const { recursive = false, maxEntries = 10000 } = options;
  const pending = [dir];
  let visitedEntries = 0;

  while (pending.length > 0 && visitedEntries < maxEntries) {
    const currentDir = pending.pop();
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (error) {
      continue;
    }

    for (const entry of entries) {
      visitedEntries += 1;
      if (entry.isFile() && entry.name.endsWith('.node')) {
        return true;
      }
      if (
        recursive &&
        entry.isDirectory() &&
        entry.name !== 'node_modules' &&
        entry.name !== '.git'
      ) {
        pending.push(path.join(currentDir, entry.name));
      }
      if (visitedEntries >= maxEntries) {
        break;
      }
    }
  }

  return false;
}

/**
 * Detect whether a package directory belongs to a native addon package.
 * Any single indicator suffices; all fs access fails safe to "not native".
 * @param {string} packageDir - Absolute package directory
 * @returns {boolean}
 */
function isNativeAddonPackage(packageDir) {
  try {
    if (fs.existsSync(path.join(packageDir, 'binding.gyp'))) {
      return true;
    }
    if (hasDotNodeFile(packageDir, { recursive: true })) {
      return true;
    }

    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')
    );
    if (pkgJson.gypfile === true) {
      return true;
    }
    const dependencies = {
      ...(pkgJson.dependencies || {}),
      ...(pkgJson.optionalDependencies || {}),
    };
    if (NATIVE_RUNTIME_LOADER_DEPENDENCIES.some((dep) => dependencies[dep])) {
      return true;
    }
  } catch (error) {
    // Fail safe: bundle as before
  }

  return false;
}

/**
 * Convert an absolute path inside a node_modules tree into the bare
 * specifier that resolves to it at runtime (`.../node_modules/@scope/pkg/a.node`
 * -> `@scope/pkg/a.node`). Returns null when the path is not inside
 * node_modules. Such a path cannot be required portably from a bundle
 * built on another machine.
 * @param {string} absolutePath - Absolute path to convert
 * @returns {string|null} - Bare specifier or null
 */
function toBareSpecifier(absolutePath) {
  const parts = absolutePath.split(/[\\/]+/);
  const idx = parts.lastIndexOf('node_modules');
  if (idx === -1 || idx === parts.length - 1) {
    return null;
  }
  return parts.slice(idx + 1).join('/');
}

/**
 * Create an async webpack/rspack externals function that externalizes
 * native addon packages (and direct `.node` requests) as commonjs.
 * @param {Object} options
 * @param {string} [options.bundleDir] - Directory containing the emitted server entry
 * @param {Function} [options.onExternalized] - Called once per unique
 *   externalized package name, e.g. for logging
 * @returns {Function} - Externals function `(data, callback)`
 */
function createNativeAddonExternals(options = {}) {
  if (
    options.forceBundle != null &&
    !Array.isArray(options.forceBundle)
  ) {
    throw new TypeError('forceBundle must be an array');
  }
  const forceBundle = options.forceBundle || [];
  // Native-or-not verdict keyed by resolved package directory
  const verdictByDir = new Map();
  // Located package directory (or null) keyed by issuer context + package
  // name. Resolution is context dependent (workspaces, nested
  // node_modules), so misses must not be cached globally by name alone
  const dirByContextName = new Map();
  // Packages already reported through onExternalized
  const reported = new Set();

  function reportExternalized(packageName) {
    if (typeof options.onExternalized !== 'function') {
      return;
    }
    if (reported.has(packageName)) {
      return;
    }
    reported.add(packageName);
    options.onExternalized(packageName);
  }

  function locatePackage(context, packageName) {
    const key = `${context}\0${packageName}`;
    if (!dirByContextName.has(key)) {
      dirByContextName.set(key, findPackageDir(context, packageName));
    }
    return dirByContextName.get(key);
  }

  function installedEntry(packageDir, entry) {
    // Rspack resolves workspace symlinks before calling externals. Refer to
    // the dependency through its installed owner when the app links to it.
    const marker = `${path.sep}node_modules${path.sep}`;
    let index;
    while ((index = packageDir.lastIndexOf(marker)) > 0) {
      packageDir = packageDir.slice(0, index);
      let owner;
      try {
        owner = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).name;
      } catch {
        continue;
      }
      const installed = owner && locatePackage(options.bundleDir, owner);
      if (installed && fs.realpathSync(installed) === fs.realpathSync(packageDir)) {
        return path.join(installed, path.relative(packageDir, entry));
      }
    }
    return entry;
  }

  function runtimeRequest(specifier, packageName, packageDir, context, binaryPath) {
    if (!options.bundleDir) return specifier;
    const visibleDir = locatePackage(options.bundleDir, packageName);
    if (visibleDir === packageDir || (visibleDir &&
        fs.realpathSync(visibleDir) === fs.realpathSync(packageDir))) return specifier;

    // A bare require from the bundle could select a different package version.
    // Node resolves symlinks, so map the selected entry back to its installed location.
    let entry = binaryPath;
    if (!entry) {
      const resolved = require.resolve(specifier, { paths: [context] });
      entry = path.join(packageDir, path.relative(fs.realpathSync(packageDir), resolved));
    }
    const relative = path.relative(options.bundleDir, installedEntry(packageDir, entry));
    if (path.isAbsolute(relative)) {
      throw new Error(`Cannot relocate native dependency ${specifier} across volumes`);
    }
    const portable = relative.split(path.sep).join('/');
    return portable.startsWith('../') ? portable : './' + portable;
  }

  return function nativeAddonExternals({ context, request, getResolve }, callback) {
    if (options.enabled === false || typeof request !== 'string' ||
        request.startsWith('meteor/')) return callback();

    const isBinary = request.endsWith('.node');
    const isFileRequest = request.startsWith('.') || path.isAbsolute(request);
    if ((!isBinary && isFileRequest) || request.startsWith('!')) return callback();

    // Direct binaries inside node_modules also have an installed package identity.
    const binaryPath = isFileRequest && (context || path.isAbsolute(request))
      ? path.resolve(context || '', request)
      : null;
    const specifier = isFileRequest ? binaryPath && toBareSpecifier(binaryPath) : request;
    if (!specifier) return callback();
    const packageName = getPackageName(specifier);
    if (!packageName) return callback();
    const packageSubpath = specifier.slice(packageName.length).replace(/^\/+/, '');
    const packageDir = binaryPath
      ? path.join(binaryPath.slice(0, -specifier.length), packageName)
      : locatePackage(context, packageName);
    if (!packageDir) {
      if (!isBinary) return callback();
      reportExternalized(packageName);
      return callback(null, 'commonjs ' + specifier);
    }

    if (!isBinary) {
      if (!verdictByDir.has(packageDir)) {
        verdictByDir.set(packageDir, isNativeAddonPackage(packageDir));
      }
      if (!verdictByDir.get(packageDir)) return callback();
    }

    function externalize(resourcePath) {
      if (shouldForceBundle(forceBundle, {
        request: specifier, packageName, packageDir, resourcePath,
      })) return callback();

      let external;
      try {
        external = runtimeRequest(specifier, packageName, packageDir, context, binaryPath);
      } catch (error) {
        return callback(error);
      }
      reportExternalized(binaryPath ? specifier : packageName);
      return callback(null, 'commonjs ' + external);
    }

    const fallbackPath = binaryPath || path.join(packageDir, packageSubpath);
    if (!forceBundle.length || binaryPath) return externalize(fallbackPath);
    // Use the compiler's resolver so entry conditions see its aliases, exports
    // and extension resolution. Keep name/directory overrides on a miss.
    if (getResolve) {
      return getResolve()(context, request, (_error, entry) =>
        externalize(entry || fallbackPath));
    }
    let entry = fallbackPath;
    try {
      entry = require.resolve(request, { paths: [context] });
    } catch {
      // The resolver may be unavailable to a caller outside the compiler.
    }
    return externalize(entry);
  };
}

module.exports = {
  createNativeAddonExternals,
  getPackageName,
  hasDotNodeFile,
  isNativeAddonPackage,
  shouldForceBundle,
  toBareSpecifier,
};
