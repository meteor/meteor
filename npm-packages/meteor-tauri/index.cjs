const { createHash } = require('node:crypto');

function merge(base, overrides) {
  const result = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const previous = result[key];
    result[key] = previous && value && typeof previous === 'object' &&
      typeof value === 'object' && !Array.isArray(previous) && !Array.isArray(value)
      ? merge(previous, value) : value;
  }
  return result;
}

// Application callbacks can select native configuration per build mode or host.
function defineConfig(overrides) {
  return context => merge(context.defaults,
    typeof overrides === 'function' ? overrides(context) : overrides);
}

function defaultsFor({ name, version, appId }) {
  const port = 20000 + createHash('sha256').update(appId).digest().readUInt16BE() % 28000;
  const origin = 'http://127.0.0.1:' + port;
  return {
    $schema: 'https://schema.tauri.app/config/2',
    identifier: 'com.meteor.' + name.toLowerCase().replace(/[^a-z0-9-]/g, ''),
    productName: name, version,
    build: { frontendDist: 'bootstrap' },
    app: {
      withGlobalTauri: true,
      windows: [{ label: 'main', title: name, url: origin + '/', width: 1024, height: 768 }],
      security: { capabilities: [{
        identifier: 'meteor-desktop', windows: ['main'], remote: { urls: [origin + '/*'] },
        permissions: ['meteor-webapp:default'],
      }] },
    },
    bundle: {
      active: true,
      resources: { '../.meteor/local/tauri/application/': 'application/' },
      icon: ['icons/32x32.png', 'icons/128x128.png', 'icons/icon.icns', 'icons/icon.ico'],
    },
  };
}

module.exports = { defineConfig, defaultsFor };
