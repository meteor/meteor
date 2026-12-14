// Capawesome owns the electron/ scaffold and its npm + electron-builder workflow.
const fs = require('fs');
const path = require('path');
const { spawnProcess } = require('meteor/tools-core/lib/process');
const { getNodeBinEnv } = require('meteor/tools-core/lib/npm');
const { ELECTRON_VERSION } = require('./constants');

// Keep this small snapshot with the native project. A server-only build can
// reproduce its compatibility marker without installing a desktop toolchain.
function recordElectronDependencies(appDir, directory) {
  const { readInstalledPackage } = require('./dependencies');
  const manifestPath = path.join(appDir, 'package.json');
  const { dependencies, devDependencies } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const versions = {};
  for (const name of Object.keys({ ...dependencies, ...devDependencies }).sort()) {
    const dep = readInstalledPackage(appDir, name);
    if (dep && (dep.capacitor?.electron || ['@capacitor/core', '@capawesome/capacitor-electron'].includes(name))) {
      versions[name] = dep.version;
    }
  }
  const file = path.join(directory, 'meteor-native-dependencies.json');
  const json = JSON.stringify(versions, null, 2) + '\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== json) fs.writeFileSync(file, json);
}

export function prepareElectronAssets(appDir, webDir, cordovaOutDir, hcpMode) {
  const appRequire = require('module').createRequire(path.join(appDir, 'package.json'));
  const { assetPath, backendUrl, bridgePath, compatibility, runtimeConfig, writeDesktopIndex } =
    appRequire('@meteorjs/capacitor/electron/bundle');
  const directory = path.resolve(appDir, webDir);
  const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
  const runtime = runtimeConfig(html);
  const hcp = hcpMode === 'webapp';
  const program = JSON.parse(fs.readFileSync(path.join(cordovaOutDir, 'program.json'), 'utf8'));
  // Capawesome serves URL paths directly. Meteor's on-disk filenames may differ.
  for (const item of program.manifest.filter(item => item.where === 'client' && item.url)) {
    const relative = assetPath(item.url);
    if (relative !== item.path) {
      const dest = path.join(directory, relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      // Isobuild files are read-only and an asset can have two URL aliases.
      fs.rmSync(dest, { force: true });
      fs.copyFileSync(path.join(cordovaOutDir, item.path), dest);
    }
  }
  const boot = path.join(directory, bridgePath);
  fs.mkdirSync(path.dirname(boot), { recursive: true });
  const core = path.join(path.dirname(appRequire.resolve('@capacitor/core')), 'capacitor.js');
  const bridge = path.join(path.dirname(appRequire.resolve('@meteorjs/capacitor/electron/bundle')), 'bridge.js');
  fs.writeFileSync(boot, [
    fs.readFileSync(core, 'utf8'), fs.readFileSync(bridge, 'utf8'),
  ].join('\n'));
  writeDesktopIndex(directory, html, runtime.ROOT_URL_PATH_PREFIX);
  const generated = path.join(appDir, 'electron', 'generated');
  fs.mkdirSync(generated, { recursive: true });
  fs.writeFileSync(path.join(generated, 'meteor-runtime.json'), JSON.stringify({
    hcp, appId: runtime.appId, rootUrl: backendUrl(runtime.ROOT_URL).href,
    ddpUrl: backendUrl(runtime.DDP_DEFAULT_CONNECTION_URL).href,
    version: runtime.autoupdate.versions['web.cordova'].version,
    compatibility: hcp ? compatibility(program) : null,
  }, null, 2));
}

function runProjectNpm(directory, args) {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return new Promise((resolve, reject) => {
    spawnProcess(command, args, {
      cwd: directory, env: getNodeBinEnv(), stdio: 'inherit',
      onError: reject,
      onExit: code => code === 0 ? resolve() : reject(new Error(`npm ${args[0]} in ${directory} exited with ${code}`)),
    });
  });
}

export async function ensureElectronProject(appDir, created) {
  const directory = path.join(appDir, 'electron');
  const manifestPath = path.join(directory, 'package.json');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(path.join(directory, 'capacitor.electron.config.ts'))) {
    throw new Error(`${directory} is not a Capawesome Electron project. Choose a different location for the existing directory before adding this platform.`);
  }
  if (created) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.devDependencies.electron = ELECTRON_VERSION;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(path.join(directory, 'main.ts'), [
      "import { createMeteorElectronApp } from '@meteorjs/capacitor/electron';",
      "import config from './capacitor.electron.config';",
      '',
      'createMeteorElectronApp(config);',
      '',
    ].join('\n'));
  }
  // An application-owned ABI revision also covers native code outside the scaffold.
  const marker = path.join(appDir, 'meteor.electron');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '1\n', { flag: 'wx' });
  recordElectronDependencies(appDir, directory);
  const modules = path.join(directory, 'node_modules');
  if (['electron', 'typescript', 'electron-builder'].every(name =>
    fs.existsSync(path.join(modules, name, 'package.json')))) return;
  const { meteor } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  if (meteor?.autoInstallDeps === false || meteor?.capacitor?.autoManageDeps === false) {
    throw new Error('Install desktop project dependencies with npm install --prefix electron --include=dev.');
  }
  const locked = ['package-lock.json', 'npm-shrinkwrap.json'].some(file => fs.existsSync(path.join(directory, file)));
  if (!locked && ['pnpm-lock.yaml', 'yarn.lock'].some(file => fs.existsSync(path.join(directory, file)))) {
    throw new Error('Install the dependencies in electron/ using its existing package manager and lockfile.');
  }
  await runProjectNpm(directory, [locked ? 'ci' : 'install', '--include=dev', '--no-audit', '--no-fund']);
}

export function verifyElectronSync(appDir) {
  const project = path.join(appDir, 'electron');
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'generated/plugin-manifest.json'), 'utf8'));
  if (!manifest.plugins.some(plugin => plugin.packageName === '@meteorjs/capacitor') ||
      !fs.existsSync(path.join(project, 'app/index.html'))) {
    throw new Error('Electron sync did not copy the web bundle and register the Meteor desktop plugin. Install the desktop-enabled @meteorjs/capacitor companion.');
  }
  // Capawesome embeds the entire root Capacitor config. Mobile build credentials
  // are not Electron runtime configuration and must not enter the desktop archive.
  const file = path.join(project, 'generated/capacitor.config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete config.ios;
  delete config.android;
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
}

export async function packageElectron(appDir, outputDir) {
  const flag = { darwin: '--mac', win32: '--win', linux: '--linux' }[process.platform];
  if (!flag) throw new Error(`Unsupported Electron packaging host: ${process.platform}`);
  const dest = path.join(outputDir, 'electron');
  fs.mkdirSync(dest, { recursive: true });
  const stage = fs.mkdtempSync(path.join(dest, '.pack-'));
  try {
    await runProjectNpm(path.join(appDir, 'electron'), [
      'run', 'pack', '--', flag, 'zip', '--publish', 'never', `--config.directories.output=${stage}`,
    ]);
    const archives = fs.readdirSync(stage).filter(name => name.endsWith('.zip'));
    if (!archives.length) throw new Error('Electron packaging produced no desktop ZIP.');
    return archives.map(name => {
      const source = path.join(stage, name);
      if (!fs.statSync(source).size) throw new Error(`Empty Electron artifact: ${name}`);
      const output = path.join(dest, name);
      fs.renameSync(source, output);
      return output;
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
