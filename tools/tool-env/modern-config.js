// Shared by bootstrap (before Babel registration), CLI and project reloads.
// Keep this module CommonJS and independent of the tool filesystem wrappers.
const DEFAULT_MODERN = {
  transpiler: true,
  minifier: true,
  webArchOnly: true,
  watcher: true,
  cordova: true,
  fastDependencyCopy: true,
  toolRuntimeCache: true,
};

// Keep the direct API's default (false) distinct from the project default.
const normalizeModernConfig = (r = false) => Object.fromEntries(
  Object.entries(DEFAULT_MODERN).map(([k, def]) => [
    k,
    r === true
      ? def
      : r === false || r?.[k] === false
        ? false
        : typeof r?.[k] === 'object'
          ? { ...r[k] }
          : def,
  ]),
);

function resolveModernConfig(configured) {
  const raw = process.env.METEOR_MODERN;
  const forced = raw && raw !== 'undefined' ? JSON.parse(raw) : undefined;
  return normalizeModernConfig(forced ?? configured ?? true);
}

module.exports = { normalizeModernConfig, resolveModernConfig };
