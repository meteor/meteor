const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('announcements during a stale manifest check trigger one trailing request', async () => {
  const first = Promise.withResolvers();
  let requests = 0;
  const window = { __TAURI__: { core: {
    invoke() { return ++requests === 1 ? first.promise : Promise.resolve(true); },
  } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../native/src/bridge.js'), 'utf8'), {
    window, document: { addEventListener() {} }, __meteor_runtime_config__: {}, clearTimeout,
  });
  let ready = 0;
  const bridge = window.WebAppLocalServer;
  bridge.onNewVersionReady(() => ready++);
  const pending = [bridge.checkForUpdates(), bridge.checkForUpdates(), bridge.checkForUpdates()];
  assert.equal(requests, 1);
  first.resolve(false);
  await Promise.all(pending);
  assert.equal(requests, 2);
  assert.equal(ready, 1);
});

test('failed native writes retry without starting a second migration or acknowledging the wrong version', async () => {
  const timers = [];
  const errors = [];
  const calls = [];
  const window = { __TAURI__: { core: {
    async invoke(command, args) {
      calls.push([command, args?.version]);
      if (calls.length % 2) throw new Error('selection.json unavailable');
    },
  } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../native/src/bridge.js'), 'utf8'), {
    window, document: { addEventListener() {} },
    __meteor_runtime_config__: { tauriPlatform: 'ios', autoupdate: { versions: { 'web.cordova': { version: 'v2' } } } },
    setTimeout: fn => timers.push(fn),
  });
  const bridge = window.WebAppLocalServer;
  bridge.onError(error => errors.push(error.message));
  let reloads = 0;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  bridge.switchToPendingVersion(() => reloads++);
  await settle();
  assert.equal(reloads, 0);
  timers.shift()();
  await settle();
  assert.equal(reloads, 1);
  bridge.startupDidComplete();
  await settle();
  timers.shift()();
  await settle();
  assert.deepEqual(calls, [
    ['plugin:meteor-webapp|switch_pending_version', undefined],
    ['plugin:meteor-webapp|switch_pending_version', undefined],
    ['plugin:meteor-webapp|startup_did_complete', 'v2'],
    ['plugin:meteor-webapp|startup_did_complete', 'v2'],
  ]);
  assert.equal(errors.length, 2);
  assert.equal(timers.length, 0);
});
