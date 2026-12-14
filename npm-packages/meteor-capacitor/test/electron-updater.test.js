const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { runInNewContext } = require('node:vm');
const { createHash } = require('node:crypto');
const { DesktopUpdater } = require('../electron/dist/updater.cjs');
const { bridgePath } = require('../electron/dist/bundle.cjs');

test('manual checks report failure and allow retry; automatic checks log failures', async () => {
  const error = new Error('Update server returned HTTP 503.');
  let offline = true;
  const errors = [];
  const window = {};
  const plugin = { async checkForUpdates() { if (offline) throw error; } };
  runInNewContext(fs.readFileSync(require.resolve('../electron/dist/bridge.js'), 'utf8'), {
    window, capacitorExports: { registerPlugin: () => plugin },
    console: { error: err => errors.push(err) },
  });
  const { checkForUpdates } = window.WebAppLocalServer;
  const check = () => new Promise((resolve, reject) => checkForUpdates(resolve, reject));
  await assert.rejects(check(), error);
  assert.deepEqual(errors, []);
  await checkForUpdates();
  assert.deepEqual(errors, [error]);
  offline = false;
  await check();
});

test('only complete compatible bundles activate; confirmed updates and failed boots survive restart', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-electron-hcp-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bundledDir = path.join(directory, 'app');
  fs.mkdirSync(path.join(bundledDir, path.dirname(bridgePath)), { recursive: true });
  fs.writeFileSync(path.join(bundledDir, bridgePath), '/* native bridge */');
  fs.writeFileSync(path.join(bundledDir, 'cordova.js'), '');
  fs.writeFileSync(path.join(bundledDir, 'index.html'), 'packaged');
  let version = 'update-one';
  let appId = 'test-app';
  let interrupt = false;
  let scriptBytes = 'code';
  const marker = {
    where: 'client', url: '/meteor-electron-compatibility.json', size: 2, hash: 'a'.repeat(40),
    sri: createHash('sha512').update('{}').digest('base64'),
  };
  const script = {
    where: 'client', url: '/__cordova/app.js', size: 4, hash: 'b'.repeat(40),
    sri: createHash('sha512').update('code').digest('base64'),
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, rootUrl);
    if (url.pathname === '/site/__cordova/manifest.json') {
      res.end(JSON.stringify({ format: 'web-program-pre1', version, manifest: [marker, script] }));
    } else if (url.pathname === '/site/__cordova/') {
      const runtime = { appId, ROOT_URL: rootUrl, DDP_DEFAULT_CONNECTION_URL: rootUrl,
        autoupdate: { versions: { 'web.cordova': { version } } } };
      res.end(`<head><script>__meteor_runtime_config__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(runtime))}"));</script></head>`);
    } else if (url.pathname === '/site/__cordova/meteor-electron-compatibility.json') {
      res.setHeader('ETag', `"${marker.hash}"`);
      res.end('{}');
    } else if (url.pathname === '/site/__cordova/app.js') {
      if (interrupt) res.destroy();
      else res.end(scriptBytes);
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const rootUrl = `http://127.0.0.1:${server.address().port}/site/`;
  const metadata = { appId, rootUrl, ddpUrl: rootUrl, compatibility: marker.hash, version: 'packaged' };
  let served;
  const notifications = [];
  function boot() {
    served = bundledDir;
    const runtime = new DesktopUpdater({ directory: path.join(directory, 'updates'), bundledDir, metadata,
      services: { bundles: { setActiveBundle(dir) { served = dir || bundledDir; } } },
      notify: (name, data) => notifications.push([name, data]),
    });
    runtime.start();
    return runtime;
  }
  let runtime = boot();
  interrupt = true;
  await assert.rejects(runtime.check(), /fetch failed|terminated/);
  assert.equal(served, bundledDir);
  assert.equal(runtime.state.pending, null);
  interrupt = false;
  scriptBytes = 'oops';
  await assert.rejects(runtime.check(), /failed integrity check/);
  assert.equal(runtime.state.pending, null);
  assert.equal(served, bundledDir);
  scriptBytes = 'code';
  await runtime.check();
  assert.deepEqual(notifications.at(-1), ['updateAvailable', { version }]);
  assert.equal(served, bundledDir);
  runtime.activate();
  const firstGood = served;
  assert.equal(fs.readFileSync(path.join(firstGood, 'app.js'), 'utf8'), 'code');
  assert.match(fs.readFileSync(path.join(firstGood, 'index.html'), 'utf8'), /src="\/__meteor_desktop\/bridge\.js"/);
  runtime.confirm();
  runtime = boot();
  assert.equal(served, firstGood);
  version = 'update-two';
  appId = 'other-app';
  await assert.rejects(runtime.check(), /different application/);
  appId = metadata.appId;
  marker.hash = 'c'.repeat(40);
  await assert.rejects(runtime.check(), /Incompatible/);
  marker.hash = metadata.compatibility;
  assert.equal(runtime.state.pending, null);
  await runtime.check();
  runtime.activate();
  assert.notEqual(served, firstGood);
  clearTimeout(runtime.timer); // Simulate process exit before Meteor confirms startup.
  runtime = boot();
  assert.equal(served, firstGood);
  await runtime.check();
  assert.equal(runtime.state.pending, null);
  version = 'fixed';
  await runtime.check();
  runtime.activate();
  runtime.confirm();
  const fixed = served;
  boot();
  assert.equal(served, fixed);
  metadata.compatibility = 'd'.repeat(40);
  const replacement = boot();
  assert.equal(served, bundledDir);
  assert.equal(replacement.state.current, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(replacement.stateFile, 'utf8')), replacement.state);
});
