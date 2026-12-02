import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { arch, desktopProgram } from './program';
import { createMeteorToolContext } from 'meteor/tools-core/lib/lifecycle';
import { getMeteorAppPlatforms, getMeteorAppPort } from 'meteor/tools-core/lib/meteor';
import { ensurePackageDependencies } from 'meteor/tools-core/lib/deps';
import { getGlobalState, setGlobalState } from 'meteor/tools-core/lib/global-state';
import { spawnProcess, stopProcess } from 'meteor/tools-core/lib/process';

const host = { darwin: 'tauri-macos', win32: 'tauri-windows', linux: 'tauri-linux' }[process.platform];
const targets = ['tauri-macos', 'tauri-windows', 'tauri-linux'];
const context = createMeteorToolContext({ provider: 'tauri' });
const { appDir, command, options } = context;
Plugin.excludeAppDirectories(['src-tauri']);
const selected = command === 'build'
  ? (options.platforms ? options.platforms.split(',') : getMeteorAppPlatforms())
  : (options.args || []);
const desktop = selected.filter(p => targets.includes(p));
if (desktop.length && ['add-platform', 'run', 'build'].includes(command) &&
    !options['server-only'] && !options._bundleOnly) {
  await prepare();
}

async function prepare() {
  if (command !== 'add-platform' && !desktop.includes(host)) {
    throw new Error('Build or run the selected Tauri desktop target on its native OS.');
  }
  if (command !== 'add-platform' && options.platforms && desktop.some(p => p !== host)) {
    throw new Error('Select only the Tauri target for this host.');
  }
  const deps = await ensurePackageDependencies({
    packageId: 'tauri', packageLabel: 'Tauri',
    dependencies: [
      { name: '@meteorjs/tauri', version: '0.1.0-alpha.0', dev: true, requireInstalled: true },
      { name: '@tauri-apps/cli', version: '2.13.0', dev: true, requireInstalled: true },
    ],
  });
  if (deps.mode === 'manual-warning') throw new Error('Install the Tauri dependencies listed above.');
  const fromApp = createRequire(path.join(appDir, 'package.json'));
  const { ensureProject, resolveConfig } = fromApp('@meteorjs/tauri/project.cjs');
  const appId = (await fs.readFile(path.join(appDir, '.meteor', '.id'), 'utf8'))
    .split(/\r?\n/).map(line => line.split('#')[0].trim()).find(Boolean);
  ensureProject(appDir, appId);
  if (command === 'add-platform') return;

  const server = options['mobile-server'] || options.server || process.env.MOBILE_ROOT_URL ||
    process.env.ROOT_URL || (command === 'run' && 'http://127.0.0.1:' + getMeteorAppPort());
  if (!server) throw new Error('Supply --server=https://your-backend for a Tauri desktop build.');
  const url = new URL(server.includes('://') ? server : 'http://' + server);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The Tauri server URL must be an HTTP(S) backend URL.');
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && command === 'build') {
    throw new Error('Use HTTPS for desktop updates outside localhost.');
  }

  Plugin.onBuildOutputReady(async ({ outputPath, buildMode }) => {
    if (!outputPath || (command === 'run' && getGlobalState('tauri.desktop.started'))) return;
    const directory = path.join(outputPath, 'programs', arch);
    const program = JSON.parse(await fs.readFile(path.join(directory, 'program.json')));
    const settingsFile = options['mobile-settings'] || options.settings;
    const settings = settingsFile ? JSON.parse(await fs.readFile(settingsFile)).public : undefined;
    const serverUrl = url.href;
    const manifest = await desktopProgram({ program, directory, appId, serverUrl,
      settings: settings || {}, production: buildMode === 'production' });
    const output = path.join(appDir, '.meteor', 'local', 'tauri');
    const application = path.join(output, 'application');
    await fs.mkdir(output, { recursive: true });
    const stage = await fs.mkdtemp(path.join(output, 'assets-'));
    try {
      for (const entry of program.manifest) {
        if (entry.where !== 'client' || !entry.url) continue;
        const dest = path.join(stage, 'assets', entry.path);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(path.join(directory, entry.path), dest);
      }
      const { index, ...metadata } = manifest;
      await fs.writeFile(path.join(stage, 'index.html'), index);
      await fs.writeFile(path.join(stage, 'program.json'), JSON.stringify(metadata));
      const config = resolveConfig(appDir, { platform: host, buildMode, command });
      const main = config.app.windows.find(w => (w.label || 'main') === 'main');
      const origin = new URL(main.url);
      if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port) {
        throw new Error('The main Tauri window needs a fixed http://127.0.0.1:port asset origin.');
      }
      await fs.writeFile(path.join(stage, 'meteor_tauri.json'), JSON.stringify({
        assetPort: Number(origin.port), serverUrl,
        ddpUrl: process.env.MOBILE_DDP_URL || process.env.DDP_DEFAULT_CONNECTION_URL || serverUrl,
      }));
      await fs.rm(application, { recursive: true, force: true });
      await fs.rename(stage, application);
      const configPath = path.join(output, 'resolved.conf.json');
      await fs.writeFile(configPath, JSON.stringify(config, null, 2));
      await runTauri(fromApp, configPath, application);
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  });
}

async function runTauri(fromApp, configPath, application) {
  const cli = path.join(path.dirname(fromApp.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
  const dev = command === 'run';
  const args = dev ? ['dev', '--no-watch'] : ['build'];
  if (!dev && options.debug) args.push('--debug');
  args.push('--config', configPath);
  const targetDir = path.join(appDir, 'src-tauri', 'target');
  const env = { CARGO_TARGET_DIR: targetDir };
  if (dev) env.METEOR_FRONTEND_DIR = application;
  const proc = spawnProcess(process.execPath, [cli, ...args], { cwd: appDir, env, stdio: 'inherit', detached: dev && process.platform !== 'win32' });
  if (dev) {
    setGlobalState('tauri.desktop.started', true);
    process.once('exit', () => stopProcess(proc));
    proc.on('error', error => console.error('Tauri launch failed:', error.message));
    proc.on('close', code => { if (code) console.error('Tauri exited with code', code); });
  } else {
    await new Promise((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', code => code === 0 ? resolve() : reject(new Error('Tauri build exited with code ' + code)));
    });
    const bundleDir = path.join(targetDir, options.debug ? 'debug' : 'release', 'bundle');
    const out = path.resolve(options.args[0], host);
    await fs.cp(bundleDir, out, { recursive: true });
    console.log('Tauri desktop artifacts:', out);
  }
}
