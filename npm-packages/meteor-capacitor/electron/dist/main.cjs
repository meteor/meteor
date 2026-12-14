const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createCapacitorElectronApp } = require('@capawesome/capacitor-electron');
const { backendUrl } = require('./bundle.cjs');

function createMeteorElectronApp(config = {}) {
  const metadata = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'generated/meteor-runtime.json'), 'utf8'));
  if (app.isPackaged) delete process.env.CAPACITOR_ELECTRON_DEV_SERVER_URL;
  const devServer = process.env.CAPACITOR_ELECTRON_DEV_SERVER_URL;
  const origins = new Set(["'self'"]);
  for (const value of [metadata.rootUrl, metadata.ddpUrl, devServer].filter(Boolean)) {
    const url = backendUrl(value);
    origins.add(url.origin);
    origins.add(url.origin.replace(/^http/, 'ws'));
  }
  const policy = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; ` +
    `connect-src ${[...origins].join(' ')}; img-src 'self' data: blob:; font-src 'self' data:; ` +
    `object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'self'`;
  return createCapacitorElectronApp({
    ...config,
    csp: {
      policy,
      devPolicy: policy.replace("script-src 'self'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'"),
      ...config.csp,
    },
    hooks: {
      ...config.hooks,
      onWindowCreated(window) {
        if (devServer) window.webContents.setUserAgent(`${window.webContents.getUserAgent()} MeteorCapacitorLivereload`);
        return config.hooks?.onWindowCreated?.(window);
      },
    },
  });
}

module.exports = { createMeteorElectronApp };
