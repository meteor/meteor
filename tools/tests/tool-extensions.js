var selftest = require('../tool-testing/selftest.js');
var Sandbox = selftest.Sandbox;

function writeFakeNativePackage(s, baseArch = 'web.browser') {
  s.mkdir('packages');
  s.mkdir('packages/fake-native');
  s.write('packages/fake-native/package.js', `
Package.describe({
  name: 'fake-native',
  version: '1.0.0',
  summary: 'Fake native provider for tool extension selftests',
});

Package.registerToolExtension({
  id: 'meteor:fake-native',
  label: 'Fake Native',
  apiVersion: '1.0',
  platforms: [
    {
      name: 'fake-native',
      kind: 'test',
      provider: 'fake-native',
      buildTargets: ['web.fake-native'],
      hcpMode: 'none',
    },
  ],
  buildTargets: [
    {
      name: 'web.fake-native',
      baseArch: ${JSON.stringify(baseArch)},
      outputKind: 'web-dir',
      runtime: 'test',
      hcpMode: 'none',
    },
  ],
  capabilities: {
    addPlatform: true,
    removePlatform: true,
    run: true,
    build: true,
  },
});
`);
}

selftest.define('tool-extension add and remove fake platform', async function () {
  const s = new Sandbox();
  await s.init();
  await s.createApp('myapp', 'standard-app');
  s.cd('myapp');
  writeFakeNativePackage(s);

  let run = s.run('add', 'fake-native');
  await run.waitSecs(60);
  await run.expectExit(0);

  run = s.run('add-platform', 'fake-native');
  await run.waitSecs(60);
  await run.match('fake-native: added platform');
  await run.expectExit(0);

  selftest.expectTrue(
    s.read('.meteor/platforms').includes('fake-native')
  );

  run = s.run('remove-platform', 'fake-native');
  await run.waitSecs(60);
  await run.match('fake-native: removed platform');
  await run.expectExit(0);

  selftest.expectFalse(
    s.read('.meteor/platforms').includes('fake-native')
  );
});

selftest.define('tool-extension removes provider and Cordova platforms together', ['cordova'], async function () {
  const s = new Sandbox();
  await s.init();
  await s.createApp('myapp', 'standard-app');
  s.cd('myapp');
  writeFakeNativePackage(s);
  const add = s.run('add', 'fake-native');
  await add.waitSecs(60);
  await add.expectExit(0);
  s.write('.meteor/platforms', 'android\nbrowser\nfake-native\nserver\n');

  const remove = s.run('remove-platform', 'fake-native', 'cordova:android');
  await remove.waitSecs(120);
  await remove.expectExit(0);
  await selftest.expectEqual(s.read('.meteor/platforms'), 'browser\nserver\n');
});

async function buildFakePlatform(baseArch) {
  const s = new Sandbox();
  await s.init();
  await s.createApp('myapp', 'standard-app');
  s.cd('myapp');
  writeFakeNativePackage(s, baseArch);

  let run = s.run('add', 'fake-native');
  await run.waitSecs(60);
  await run.expectExit(0);

  run = s.run('build', '../out', '--directory', '--platforms=fake-native');
  await run.waitSecs(120);
  await run.expectExit(0);
  const { programs } = JSON.parse(s.read('../out/bundle/star.json'));
  selftest.expectTrue(programs.some(program => program.arch === baseArch));
  const otherArch = baseArch === 'web.browser' ? 'web.cordova' : 'web.browser';
  selftest.expectFalse(programs.some(program => program.arch === otherArch));
  const { manifest } = JSON.parse(s.read(`../out/bundle/programs/${baseArch}/program.json`));
  selftest.expectTrue(manifest.some(asset => asset.where === 'client' && asset.type === 'js'));
  return s;
}

selftest.define('tool-extension build accepts fake platform with a native base', async function () {
  await buildFakePlatform('web.cordova');
});

selftest.define('tool-extension build accepts fake platform', async function () {
  const s = await buildFakePlatform('web.browser');

  // A known fallback platform that is not configured does not perform a
  // mobile build or require a mobile server URL.
  const run = s.run('build', '../out-no-mobile', '--directory', '--platforms=android');
  await run.waitSecs(120);
  await run.expectExit(0);
});

selftest.define('tool-extension server-only build serves Electron updates without a desktop SDK', async function () {
  const s = new Sandbox();
  await s.init();
  await s.createApp('myapp', 'standard-app');
  s.cd('myapp');
  const add = s.run('add', 'capacitor');
  await add.waitSecs(60);
  await add.expectExit(0);
  s.write('meteor.electron', '1\n');

  for (const name of ['electron', 'capacitor:electron']) {
    const run = s.run('build', '../out', '--directory', '--server-only', `--platforms=${name}`);
    await run.waitSecs(120);
    await run.expectExit(0);
    const { manifest } = JSON.parse(s.read('../out/bundle/programs/web.cordova/program.json'));
    selftest.expectTrue(manifest.some(asset =>
      asset.where === 'client' && asset.url === '/meteor-electron-compatibility.json'));
    await selftest.expectEqual(s.readDir('electron'), null);
    await selftest.expectEqual(s.readDir('../out/electron'), null);
  }
});

selftest.define('tool-extension run accepts fake platform as target', async function () {
  const s = new Sandbox();
  await s.init();
  await s.createApp('myapp', 'standard-app');
  s.cd('myapp');
  writeFakeNativePackage(s);

  let run = s.run('add', 'fake-native');
  await run.waitSecs(60);
  await run.expectExit(0);

  run = s.run('run', 'fake-native', '--once');
  await run.waitSecs(120);
  await run.match('App running');
  await run.stop();
});
