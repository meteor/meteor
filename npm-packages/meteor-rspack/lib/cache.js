const gte = require('semver/functions/gte');

function applyPersistentCacheDefault(config, rspackVersion) {
  if (
    config.cache?.type === 'persistent' &&
    config.experiments?.newCache === undefined &&
    gte(rspackVersion, '2.3.0')
  ) {
    // Custom expiration and portable caches require the previous engine in 2.3.
    config.experiments = {
      ...config.experiments,
      newCache: config.cache.maxAge === undefined && !config.cache.portable,
    };
  }
}

module.exports = { applyPersistentCacheDefault };
