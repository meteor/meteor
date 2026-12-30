const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ensureProject, resolveConfig, workspace } = require('../project.cjs');
const { ensureMobileProject, mobileArgs } = require('../mobile.cjs');
const { collectMobileArtifacts } = require('../artifacts.cjs');

async function fixture(t) {
  const app = await fs.mkdtemp(path.join(os.tmpdir(), 'meteor-tauri-'));
  t.after(() => fs.rm(app, { recursive: true, force: true }));
  await fs.writeFile(path.join(app, 'package.json'), '{"name":"example","version":"1.0.0"}');
  ensureProject(app, 'app-id');
  return app;
}

test('mobile embeds a platform-specific program with a matching loopback IPC grant', async t => {
  const app = await fixture(t);
  const desktop = resolveConfig(app, { platform: 'tauri-macos' });
  for (const os of ['android', 'ios']) {
    const config = resolveConfig(app, { platform: `tauri-${os}` });
    const origin = new URL(config.app.windows[0].url);
    assert.equal(origin.hostname, '127.0.0.1');
    assert.notEqual(origin.href, desktop.app.windows[0].url);
    assert.deepEqual(config.app.security.capabilities[0].remote.urls, [origin.href + '*']);
    assert.equal(config.build.frontendDist, `../.meteor/local/tauri/${os}/application`);
    assert.deepEqual(config.bundle.resources, []);
  }
  assert.deepEqual(resolveConfig(app, { platform: 'tauri-macos' }), desktop);
});

test('a separate Meteor workspace only redirects Meteor resources, retaining app overlays', async t => {
  const app = await fixture(t);
  const dir = path.join(app, 'src-tauri');
  const native = await fs.readFile(path.join(dir, 'tauri.conf.json'), 'utf8');
  for (const os of ['android', 'ios', 'macos']) {
    await fs.writeFile(path.join(dir, `tauri.${os}.conf.json`), JSON.stringify({
      bundle: { resources: { 'licenses/': 'licenses/' } },
      build: { beforeBuildCommand: 'npm run icons' },
    }));
    for (const local of ['.meteor/test1', path.join(app, 'build cache')]) {
      const root = workspace(app, local);
      const config = resolveConfig(app, { platform: `tauri-${os}`, workspace: root });
      assert.equal(config.build.beforeBuildCommand, 'npm run icons');
      const resources = config.bundle.resources;
      assert.equal(resources['licenses/'], 'licenses/');
      assert.equal(resources['../.meteor/local/tauri/application/'], null);
      if (os === 'macos') {
        const [key] = Object.keys(resources).filter(k => resources[k] === 'application/');
        assert.equal(path.resolve(dir, key), path.resolve(app, local, 'tauri/application'));
      } else {
        assert.equal(path.resolve(dir, config.build.frontendDist), path.resolve(app, local, 'tauri', os, 'application'));
      }
    }
  }
  assert.equal(await fs.readFile(path.join(dir, 'tauri.conf.json'), 'utf8'), native);
});

test('init runs once per OS and preserves release network policy and incomplete projects', async t => {
  const app = await fixture(t);
  const init = async (dir, marker) => {
    const project = path.join(app, 'src-tauri', 'gen', dir);
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(project, marker), 'original');
  };
  const android = await ensureMobileProject(app, 'android', () => init('android', 'gradlew'));
  const xml = path.join(android, 'app/src/release/res/xml/meteor_network_security.xml');
  assert.match(await fs.readFile(xml, 'utf8'), /<domain includeSubdomains="false">127\.0\.0\.1<\/domain>/);
  await fs.writeFile(xml, 'custom');
  await ensureMobileProject(app, 'android', assert.fail);
  assert.equal(await fs.readFile(xml, 'utf8'), 'custom');
  await init('apple', 'user-file');
  await assert.rejects(ensureMobileProject(app, 'ios', assert.fail), /Incomplete Tauri project/);
  await init('apple', 'project.yml');
  await ensureMobileProject(app, 'ios', assert.fail);
});

test('run selects only the requested device and leaves reload to Meteor', () => {
  const env = { METEOR_TAURI_IOS_DEVICE: 'My iPhone', METEOR_TAURI_ANDROID_DEVICE: 'Pixel' };
  for (const [os, device] of [['ios', 'My iPhone'], ['android', 'Pixel']]) {
    const args = mobileArgs(os, 'run', {}, env);
    assert.equal(args.at(-1), device);
    assert.ok(args.includes('--no-watch') && args.includes('--no-dev-server'));
  }
  assert.throws(() => mobileArgs('android', 'build', { packageType: 'ipa' }, {}), /packageType/);
});

test('Android collection selects the requested format and profile and rejects ambiguous outputs', async t => {
  const app = await fixture(t);
  const out = path.join(app, 'dist');
  const outputs = path.join(app, 'app/build/outputs');
  for (const [subdir, file] of [['apk/universal/debug', 'debug.apk'], ['apk/universal/release', 'release.apk'],
    ['bundle/universalRelease', 'release.aab']]) {
    await fs.mkdir(path.join(outputs, subdir), { recursive: true });
    await fs.writeFile(path.join(outputs, subdir, file), file);
  }
  const collect = opts => collectMobileArtifacts(app, out, 'android', mobileArgs('android', 'build', opts, {}));
  assert.deepEqual(await collect({ debug: true }), [path.join(out, 'debug.apk')]);
  assert.deepEqual(await collect({}), [path.join(out, 'release.aab')]);
  assert.deepEqual(await collect({ packageType: 'apk' }), [path.join(out, 'release.apk')]);
  await fs.writeFile(path.join(outputs, 'apk/universal/debug/other.apk'), 'stale');
  await assert.rejects(collect({ debug: true }), /found 2/);
});

test('iOS exports the simulator app or device IPA, excluding stale architectures and archives', async t => {
  const app = await fixture(t);
  const out = path.join(app, 'dist');
  for (const arch of ['x86_64', 'arm64-sim', 'arm64', 'Old.xcarchive']) {
    const dir = path.join(app, 'build', arch);
    await fs.mkdir(path.join(dir, 'Example.app'), { recursive: true });
    await fs.writeFile(path.join(dir, 'Example.app', 'Example'), arch);
    await fs.writeFile(path.join(dir, 'Example.ipa'), arch);
  }
  for (const [target, arch] of [['x86_64', 'x86_64'], ['aarch64-sim', 'arm64-sim'], ['aarch64', 'arm64']]) {
    const args = mobileArgs('ios', 'build', {}, { METEOR_TAURI_IOS_TARGET: target });
    const [file] = await collectMobileArtifacts(app, out, 'ios', args);
    const appFile = arch === 'arm64' ? file : path.join(file, 'Example');
    assert.equal(await fs.readFile(appFile, 'utf8'), arch);
  }
});
