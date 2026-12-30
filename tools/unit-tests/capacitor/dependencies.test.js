const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('../../../packages/tools-core/lib/npm', () => ({
  ...jest.requireActual('../../../packages/tools-core/lib/npm'),
  installNpmDependency: jest.fn(async () => true),
}));
jest.mock('meteor/tools-core/lib/deps', () => require('../../../packages/tools-core/lib/deps'), { virtual: true });
jest.mock('meteor/tools-core/lib/npm', () => require('../../../packages/tools-core/lib/npm'), { virtual: true });
jest.mock('meteor/tools-core/lib/meteor', () => require('../../../packages/tools-core/lib/meteor'), { virtual: true });
jest.mock('meteor/tools-core/lib/global-state', () => require('../../../packages/tools-core/lib/global-state'), { virtual: true });
jest.mock('meteor/tools-core/lib/log', () => require('../../../packages/tools-core/lib/log'), { virtual: true });

const { installNpmDependency } = require('../../../packages/tools-core/lib/npm');
describe('Capacitor host dependencies', () => {
  let detectMissingOrOutdatedDeps;
  let ensureCapacitorInstalled;
  let getCapacitorDependenciesForPlatforms;
  let appDir;
  let previousCwd;
  let previousPackage;

  beforeEach(() => {
    previousCwd = process.cwd();
    previousPackage = global.Package;
    global.Package = { meteor: { Meteor: { isDebug: false }, global: { currentCommand: { name: 'run', options: {} } } } };
    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-capacitor-deps-'));
    process.chdir(appDir);
    installNpmDependency.mockClear();
    writeManifest({ name: 'fixture', meteor: { autoInstallDeps: false } });
    ({ detectMissingOrOutdatedDeps } = require('../../../packages/tools-core/lib/deps'));
    ({ ensureCapacitorInstalled, getCapacitorDependenciesForPlatforms } = require('../../../packages/capacitor/lib/dependencies'));
  });

  afterEach(() => {
    process.chdir(previousCwd);
    if (previousPackage === undefined) delete global.Package;
    else global.Package = previousPackage;
    fs.rmSync(appDir, { recursive: true, force: true });
  });

  function writeManifest(manifest) {
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(manifest));
  }

  function installFixture(name, version, directory = appDir, extra = {}) {
    const packageDir = path.join(directory, 'node_modules', name);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name, version, ...extra }));
  }

  test('manual mode provides scoped commands without installing or rewriting the app', async () => {
    const manifest = fs.readFileSync('package.json', 'utf8');
    const result = await ensureCapacitorInstalled({ platforms: ['android'] });
    expect(installNpmDependency).not.toHaveBeenCalled();
    expect(result.mode).toBe('manual-warning');
    expect(result.installCommands.join('\n')).toContain('@capacitor/android');
    expect(result.installCommands.join('\n')).not.toContain('@capacitor/ios');
    expect(fs.readFileSync('package.json', 'utf8')).toBe(manifest);
    expect(fs.existsSync('node_modules')).toBe(false);
  });

  test('update --npm overrides manual mode and includes build tools in both installation steps', async () => {
    global.Package.meteor.global.currentCommand = { name: 'update', options: { npm: true } };
    const result = await ensureCapacitorInstalled({ platforms: ['android'] });
    expect(result.installed).toBe(true);
    expect(installNpmDependency).toHaveBeenCalledWith(
      expect.arrayContaining(['@capacitor/cli@9.0.0', '@meteorjs/capacitor@0.2.0-alpha.2']),
      expect.objectContaining({ dev: true, includeDev: true, packageManager: 'npm' }),
    );
    expect(installNpmDependency).toHaveBeenCalledWith(
      expect.arrayContaining(['@capacitor/core@9.0.0', '@capacitor/android@9.0.0']),
      expect.objectContaining({ dev: false, includeDev: true, packageManager: 'npm' }),
    );
  });

  test('new apps install the supported baseline with automatic installation enabled by default', async () => {
    writeManifest({ name: 'fixture' });
    const result = await ensureCapacitorInstalled({ platforms: ['android'] });
    expect(result.mode).toBe('auto-install');
    expect(installNpmDependency).toHaveBeenCalledWith(
      expect.arrayContaining(['@capacitor/core@9.0.0', '@capacitor/android@9.0.0']),
      expect.objectContaining({ dev: false, includeDev: true }),
    );
  });

  test.each(['7.6.7', '8.6.3'])('app-managed Capacitor %s runs without changing its stack', async version => {
    const deps = getCapacitorDependenciesForPlatforms(['android']);
    const manifest = { meteor: { capacitor: { autoManageDeps: false } }, dependencies: {} };
    for (const { name } of deps) {
      const pinned = name === '@meteorjs/capacitor' ? '0.2.0-alpha.1' : version;
      manifest.dependencies[name] = pinned;
      installFixture(name, pinned);
    }
    writeManifest(manifest);
    fs.writeFileSync('package-lock.json', '{}');
    expect((await ensureCapacitorInstalled({ platforms: ['android'] })).mode).toBe('unmanaged');
    expect(installNpmDependency).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync('package.json', 'utf8'))).toEqual(manifest);
    expect(fs.readFileSync('package-lock.json', 'utf8')).toBe('{}');
  });

  test('app-managed native preparation reports missing packages and update --npm skips them', async () => {
    writeManifest({ meteor: { capacitor: { autoManageDeps: false } } });
    await expect(ensureCapacitorInstalled({ platforms: ['ios'] })).rejects.toThrow(/@capacitor\/ios/);
    global.Package.meteor.global.currentCommand = { name: 'update', options: { npm: true } };
    expect((await ensureCapacitorInstalled({ platforms: ['ios'] })).mode).toBe('unmanaged');
    expect(installNpmDependency).not.toHaveBeenCalled();
    expect(fs.existsSync('node_modules')).toBe(false);
  });

  test('checking Android does not suppress a later iOS dependency check', async () => {
    await ensureCapacitorInstalled({ platforms: ['android'] });
    const ios = await ensureCapacitorInstalled({ platforms: ['ios'] });
    expect(ios.mode).toBe('manual-warning');
    expect(ios.installCommands.join('\n')).toContain('@capacitor/ios');
    expect(ios.installCommands.join('\n')).not.toContain('@capacitor/android');
    expect((await ensureCapacitorInstalled({ platforms: ['ios'] })).mode).toBe('noop');
  });

  test('desktop dependencies are only requested by the Electron target', () => {
    const companion = platforms => getCapacitorDependenciesForPlatforms(platforms)
      .find(dep => dep.name === '@meteorjs/capacitor');
    expect(companion(['android']).version).toBe('0.2.0-alpha.2');
    expect(companion(['android', 'electron']).version).toBe(
      require('../../../npm-packages/meteor-capacitor/package.json').version);
    installFixture('@meteorjs/capacitor', '0.2.0-alpha.2');
    writeManifest({ devDependencies: { '@meteorjs/capacitor': '^0.2.0-alpha.1' } });
    expect(detectMissingOrOutdatedDeps([companion(['electron'])])[0].status).toBe('outdated');
    const names = platforms => getCapacitorDependenciesForPlatforms(platforms).map(dep => dep.name);
    expect(names(['electron'])).toContain('@capawesome/capacitor-electron');
    expect(names(['electron'])).not.toContain('@capacitor/android');
    expect(names(['electron'])).not.toContain('parse5');
    for (const platforms of [undefined, [], ['android', 'ios']]) {
      expect(names(platforms)).not.toContain('@capawesome/capacitor-electron');
      expect(names(platforms)).not.toContain('parse5');
    }
  });

  test('accepts native tooling in devDependencies while requiring installed tools and valid local runtime links', () => {
    const dependencies = getCapacitorDependenciesForPlatforms(['android']);
    const manifest = { dependencies: {}, devDependencies: {} };
    for (const dep of dependencies) {
      const version = dep.version.replace(/^\^/, '');
      manifest[dep.dev ? 'devDependencies' : 'dependencies'][dep.name] = `^${version}`;
      installFixture(dep.name, version);
    }
    manifest.devDependencies['@capacitor/android'] = manifest.dependencies['@capacitor/android'];
    delete manifest.dependencies['@capacitor/android'];
    // A declaration alone cannot make the native CLI executable.
    fs.rmSync(path.join(appDir, 'node_modules/@capacitor/cli'), { recursive: true });
    // Local development links still need to meet the runtime version floor.
    manifest.devDependencies['@meteorjs/capacitor'] = 'file:../meteor-capacitor';
    installFixture('@meteorjs/capacitor', '0.1.0');
    writeManifest(manifest);
    const statuses = Object.fromEntries(detectMissingOrOutdatedDeps(dependencies).map(dep => [dep.name, dep.status]));
    expect(statuses).toEqual({
      '@capacitor/core': 'ok',
      '@capacitor/cli': 'missing',
      '@meteorjs/capacitor': 'outdated',
      '@capacitor/android': 'ok',
    });
  });

  test('accepts a correctly declared runtime hoisted to the workspace node_modules', () => {
    installFixture('@capacitor/core', '9.0.0');
    const nestedApp = path.join(appDir, 'apps', 'native');
    fs.mkdirSync(nestedApp, { recursive: true });
    fs.writeFileSync(path.join(nestedApp, 'package.json'), JSON.stringify({ dependencies: { '@capacitor/core': '^9.0.0' } }));
    const dependency = getCapacitorDependenciesForPlatforms([]).filter(dep => dep.name === '@capacitor/core');
    expect(detectMissingOrOutdatedDeps(dependency, { cwd: nestedApp })[0].status).toBe('ok');
  });

  test('only Capacitor runs require the native Rspack preview', async () => {
    const { ensureRspackInstalled } = require('../../../packages/rspack/lib/dependencies');
    const context = global.Package.meteor.global;
    context.packageVersionMap = { capacitor: '0.1.0-alpha.0', rspack: '1.4.0' };
    context.currentCommand.options.args = ['android'];
    writeManifest({ devDependencies: { '@meteorjs/rspack': '^3.0.0' } });
    const { NATIVE_METEOR_RSPACK_VERSION: version } = require('../../../packages/rspack/lib/constants');
    // Neither the published beta nor the Rstest preview supports native live reload.
    for (const installed of ['3.0.0', '3.1.0-beta.0', '3.1.0-beta.1']) {
      installFixture('@meteorjs/rspack', installed);
      await expect(ensureRspackInstalled()).rejects.toThrow(`@meteorjs/rspack >= ${version}`);
    }

    // Neither browser runs nor Cordova need the preview.
    installFixture('@meteorjs/rspack', '3.1.0-beta.0');
    context.currentCommand.options.args = [];
    await ensureRspackInstalled();
    context.currentCommand.options.args = ['android'];
    delete context.packageVersionMap.capacitor;
    await ensureRspackInstalled();
  });

  test('Electron requires its WebSocket support while mobile can use the native preview', async () => {
    const { ensureRspackInstalled } = require('../../../packages/rspack/lib/dependencies');
    const { version } = require('../../../npm-packages/meteor-rspack/package.json');
    const context = global.Package.meteor.global;
    context.packageVersionMap = { capacitor: '0.1.0-alpha.0', rspack: '1.4.0' };
    writeManifest({ devDependencies: { '@meteorjs/rspack': '^3.0.0' } });
    installFixture('@meteorjs/rspack', '3.1.0-beta.2');
    context.currentCommand.nativeTargets = [{ provider: 'capacitor', name: 'android' }];
    await ensureRspackInstalled();
    context.currentCommand.nativeTargets = [{ provider: 'capacitor', name: 'electron' }];
    await expect(ensureRspackInstalled()).rejects.toThrow(`Electron development requires @meteorjs/rspack >= ${version}`);
    installFixture('@meteorjs/rspack', version);
    await ensureRspackInstalled();
  });

  test.each(['file:../companion.tgz', '^3.0.0'])(
    'accepts a hoisted checkout preview installed over %s without replacing it', async spec => {
      const { ensureRspackInstalled } = require('../../../packages/rspack/lib/dependencies');
      const { version } = require('../../../npm-packages/meteor-rspack/package.json');
      const context = global.Package.meteor.global;
      context.packageVersionMap = { capacitor: '0.1.0-alpha.0', rspack: '1.4.0' };
      context.currentCommand.options.args = ['ios'];
      // The examples use --no-save, so the declared range can still point to stable.
      installFixture('@meteorjs/rspack', version);
      const app = path.join(appDir, 'app');
      fs.mkdirSync(app);
      process.chdir(app);
      fs.writeFileSync('package.json', JSON.stringify({ devDependencies: { '@meteorjs/rspack': spec } }));
      await ensureRspackInstalled();
      const requested = installNpmDependency.mock.calls.flatMap(([specs]) => specs);
      expect(requested.some(name => name.startsWith('@meteorjs/rspack@'))).toBe(false);
    },
  );

  test.each(['^7.6.7', '^8.6.3', '>=9.0.0', '^8.0.0 || ^9.0.0', '^10.0.0'])(
    'rejects unsupported declarations (%s) before installing missing dependencies', async version => {
      writeManifest({ dependencies: { '@capacitor/core': version } });
      installFixture('@capacitor/core', '9.0.0');
      const before = fs.readFileSync('package.json', 'utf8');
      await expect(ensureCapacitorInstalled({ platforms: ['android'] })).rejects.toThrow(/autoManageDeps/);
      expect(installNpmDependency).not.toHaveBeenCalled();
      expect(fs.readFileSync('package.json', 'utf8')).toBe(before);
    },
  );

  test('rejects an installed mixed-major stack before auto-installing anything', async () => {
    writeManifest({ dependencies: { '@capacitor/core': '^9.0.0', '@capacitor/android': '^9.0.0' } });
    installFixture('@capacitor/core', '9.0.0');
    installFixture('@capacitor/android', '7.6.7');
    await expect(ensureCapacitorInstalled({ platforms: ['android'] })).rejects.toThrow(/@capacitor\/android has installed version 7/);
    expect(installNpmDependency).not.toHaveBeenCalled();
  });

  test('checks plugin core peers without assuming the plugin major matches Capacitor', async () => {
    writeManifest({ dependencies: { '@capacitor/core': '^9.0.0', 'scanner-plugin': '^3.0.0' } });
    installFixture('@capacitor/core', '9.0.0');
    installFixture('scanner-plugin', '3.0.0');
    const pluginPath = path.join(appDir, 'node_modules/scanner-plugin/package.json');
    fs.writeFileSync(pluginPath, JSON.stringify({ version: '3.0.0', peerDependencies: { '@capacitor/core': '^7.0.0' } }));
    await expect(ensureCapacitorInstalled({ platforms: ['android'] })).rejects.toThrow(/scanner-plugin requires @capacitor\/core/);
    expect(installNpmDependency).not.toHaveBeenCalled();
    fs.writeFileSync(pluginPath, JSON.stringify({ version: '3.0.0', peerDependencies: { '@capacitor/core': '^9.0.0' } }));
    expect((await ensureCapacitorInstalled({ platforms: ['android'] })).installed).toBe(true);
  });

  test('preserves newer compatible Capacitor 9 installs and bounded ranges in devDependencies', async () => {
    const dependencies = getCapacitorDependenciesForPlatforms(['android']);
    const manifest = { devDependencies: {} };
    for (const dep of dependencies) {
      const version = dep.name.startsWith('@capacitor/') ? '9.1.0' : dep.version;
      manifest.devDependencies[dep.name] = dep.name.startsWith('@capacitor/') ? '>=9.1.0 <10.0.0' : `^${version}`;
      installFixture(dep.name, version);
    }
    writeManifest(manifest);
    const before = fs.readFileSync('package.json', 'utf8');
    expect((await ensureCapacitorInstalled({ platforms: ['android'] })).mode).toBe('noop');
    expect(installNpmDependency).not.toHaveBeenCalled();
    expect(fs.readFileSync('package.json', 'utf8')).toBe(before);
  });

  test('repairs an older Meteor companion while preserving the installed Capacitor core', async () => {
    writeManifest({ dependencies: { '@capacitor/core': '^9.0.0' }, devDependencies: { '@meteorjs/capacitor': '0.2.0-alpha.1' } });
    installFixture('@capacitor/core', '9.0.0');
    installFixture('@meteorjs/capacitor', '0.2.0-alpha.1', appDir, { peerDependencies: { '@capacitor/core': '^8.0.0' } });
    await ensureCapacitorInstalled({ platforms: ['android'] });
    const requested = installNpmDependency.mock.calls.flatMap(([specs]) => specs);
    expect(requested).toContain('@meteorjs/capacitor@0.2.0-alpha.2');
    expect(requested).not.toContain('@capacitor/core@9.0.0');
  });

  test('keeps a packed companion when its installed version satisfies the app range and Meteor minimum', () => {
    const companion = getCapacitorDependenciesForPlatforms([]).find(dep => dep.name === '@meteorjs/capacitor');
    writeManifest({ devDependencies: { [companion.name]: '^0.2.0-alpha.1' } });
    installFixture(companion.name, '0.2.0-alpha.1');
    expect(detectMissingOrOutdatedDeps([companion])[0].status).toBe('outdated');
    installFixture(companion.name, companion.version);
    expect(detectMissingOrOutdatedDeps([companion])[0].status).toBe('ok');
    writeManifest({ devDependencies: { [companion.name]: '0.2.0-alpha.1' } });
    expect(detectMissingOrOutdatedDeps([companion])[0].status).toBe('outdated');
  });
});
