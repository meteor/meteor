import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { arch, tauriProgram } from './program';
import { createMeteorToolContext } from 'meteor/tools-core/lib/lifecycle';
import { getMeteorAppPlatforms, getMeteorAppPort } from 'meteor/tools-core/lib/meteor';
import { ensurePackageDependencies } from 'meteor/tools-core/lib/deps';
import { getGlobalState, setGlobalState } from 'meteor/tools-core/lib/global-state';
import { sendSignal, spawnProcess } from 'meteor/tools-core/lib/process';
import { selectTargets, isMobile, resolveServerUrl } from './targets';

const host = { darwin: 'tauri-macos', win32: 'tauri-windows', linux: 'tauri-linux' }[process.platform];
const context = createMeteorToolContext({ provider: 'tauri' });
const { command, options } = context;
const appDir = options.appDir ? Plugin.convertToOSPath(options.appDir) : context.appDir;
Plugin.excludeAppDirectories(['src-tauri']);
const targets = selectTargets({
  command, options, host,
  nativeTargets: Package.meteor.global.currentCommand?.nativeTargets || [],
  platforms: command === 'build' && !options.platforms ? getMeteorAppPlatforms() : [],
});
if (targets.length) await prepare();

async function prepare() {
  const deps = await ensurePackageDependencies({
    cwd: appDir,
    packageId: 'tauri', packageLabel: 'Tauri',
    dependencies: [
      { name: '@meteorjs/tauri', version: '0.1.0-alpha.0', dev: true, requireInstalled: true },
      { name: '@tauri-apps/cli', version: '2.13.0', dev: true, requireInstalled: true },
    ],
  });
  if (deps.mode === 'manual-warning') throw new Error('Install the Tauri dependencies listed above.');
  const fromApp = createRequire(path.join(appDir, 'package.json'));
  const { ensureProject, resolveConfig, workspace } = fromApp('@meteorjs/tauri/project.cjs');
  const root = workspace(appDir);
  const appId = (await fs.readFile(path.join(appDir, '.meteor', '.id'), 'utf8'))
    .split(/\r?\n/).map(line => line.split('#')[0].trim()).find(Boolean);
  ensureProject(appDir, appId);
  for (const platform of targets) {
    const mobile = isMobile(platform);
    const os = platform.slice('tauri-'.length);
    const output = path.join(root, mobile ? os : '');
    const configPath = path.join(output, command + '.conf.json');
    let project;
    if (mobile) {
      const { ensureMobileProject } = fromApp('@meteorjs/tauri/mobile.cjs');
      project = await ensureMobileProject(appDir, os, async () => {
        await fs.mkdir(output, { recursive: true });
        const buildMode = options.debug || command !== 'build' ? 'development' : 'production';
        const config = resolveConfig(appDir, { platform, command, buildMode });
        await fs.writeFile(configPath, JSON.stringify(config, null, 2));
        await runTauri({ fromApp, platform, configPath, action: 'init' });
      });
    }
    if (command !== 'add-platform') {
      registerOutput({ fromApp, resolveConfig, appId, platform, output, configPath, project });
    }
  }
}

function registerOutput({ fromApp, resolveConfig, appId, platform, output, configPath, project }) {
  const serverUrl = resolveServerUrl({ platform, command, options, port: getMeteorAppPort() });
  const key = `tauri.${platform}.started`;
  Plugin.onBuildOutputReady(async ({ outputPath, buildMode }) => {
    if (!outputPath || (command === 'run' && getGlobalState(key))) return;
    const directory = path.join(Plugin.convertToOSPath(outputPath), 'programs', arch);
    const program = JSON.parse(await fs.readFile(path.join(directory, 'program.json')));
    const settingsFile = options['mobile-settings'] || options.settings;
    const settings = settingsFile ? JSON.parse(await fs.readFile(settingsFile)).public : undefined;
    const manifest = await tauriProgram({ program, directory, appId, serverUrl,
      settings: settings || {}, production: buildMode === 'production' });
    const application = path.join(output, 'application');
    await fs.mkdir(output, { recursive: true });
    const stage = await fs.mkdtemp(path.join(output, 'assets-'));
    try {
      const copied = new Set();
      for (const entry of program.manifest) {
        if (entry.where !== 'client' || !entry.url || copied.has(entry.path)) continue;
        copied.add(entry.path);
        const dest = path.join(stage, 'assets', entry.path);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(path.join(directory, entry.path), dest);
        // Isobuild files can be read-only. Tauri refreshes its resource copies in place.
        await fs.chmod(dest, 0o644);
      }
      const { index, ...metadata } = manifest;
      await fs.writeFile(path.join(stage, 'index.html'), index);
      await fs.writeFile(path.join(stage, 'program.json'), JSON.stringify(metadata));
      const config = resolveConfig(appDir, { platform, buildMode, command });
      const main = config.app?.windows?.find(w => (w.label || 'main') === 'main');
      const origin = new URL(main?.url || 'about:blank');
      if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port) {
        throw new Error('The main Tauri window needs a fixed http://127.0.0.1:port asset origin.');
      }
      await fs.writeFile(path.join(stage, 'meteor_tauri.json'), JSON.stringify({
        assetPort: Number(origin.port), serverUrl,
        ddpUrl: process.env.MOBILE_DDP_URL || process.env.DDP_DEFAULT_CONNECTION_URL || serverUrl,
      }));
      await fs.rm(application, { recursive: true, force: true });
      await fs.rename(stage, application);
      await fs.writeFile(configPath, JSON.stringify(config, null, 2));
      // Keep the live window's initial program immutable if a build is started
      // in the same project while the development app is still running.
      if (command === 'run' && !project) await fs.cp(application, stage, { recursive: true });
      await runTauri({ fromApp, platform, project, configPath, stage, key, action: command });
    } finally {
      if (command !== 'run' || !getGlobalState(key)) {
        await fs.rm(stage, { recursive: true, force: true });
      }
    }
  });
}

async function runTauri({ fromApp, platform, project, configPath, stage, key, action }) {
  const cli = path.join(path.dirname(fromApp.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
  const dev = action === 'run';
  const mobile = isMobile(platform);
  const os = platform.slice('tauri-'.length);
  const args = mobile
    ? fromApp('@meteorjs/tauri/mobile.cjs').mobileArgs(os, action, options)
    : dev ? ['dev', '--no-watch'] : ['build'];
  if (!mobile && !dev && options.debug) args.push('--debug');
  args.push('--config', configPath);
  const env = {};
  if (os === 'ios' && process.arch === 'x64' && action !== 'init') {
    const wrapper = fromApp.resolve('@meteorjs/tauri/ios-simulator/xcodebuild');
    env.PATH = path.dirname(wrapper) + path.delimiter + process.env.PATH;
  }
  let bundleDir;
  if (!mobile) {
    const targetDir = path.join(path.dirname(configPath), 'target');
    const profileDir = path.join(targetDir, dev || options.debug ? 'debug' : 'release');
    bundleDir = path.join(profileDir, 'bundle');
    // This is the provider's own build cache. Each collection describes this invocation.
    if (!dev) await fs.rm(bundleDir, { recursive: true, force: true });
    await fs.rm(path.join(profileDir, 'application'), { recursive: true, force: true });
    env.CARGO_TARGET_DIR = targetDir;
    if (dev) env.METEOR_FRONTEND_DIR = stage;
  }
  // With --no-watch the mobile CLI can exit as soon as it deploys, leaving
  // adb logcat or simctl streaming. Keep the pipes until the last writer
  // closes so we retain the process group for shutdown and don't redeploy
  // on the next web-only change.
  const streamLogs = dev && mobile && process.platform !== 'win32';
  const proc = spawnProcess(process.execPath, [cli, ...args], {
    cwd: appDir,
    env,
    stdio: streamLogs ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    detached: dev && process.platform !== 'win32',
  });
  if (streamLogs) {
    proc.stdout.pipe(process.stdout);
    proc.stderr.pipe(process.stderr);
  }
  if (dev) {
    setGlobalState(key, true);
    // Meteor re-raises shutdown signals, which can bypass Node's exit event.
    // Signal the detached group as well as the CLI (adb/simctl stream logs).
    const events = ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'];
    const detach = () => events.forEach(event => process.removeListener(event, onExit));
    const onExit = () => {
      detach();
      sendSignal(proc, 'SIGTERM');
      try { rmSync(stage, { recursive: true, force: true }); }
      catch (error) { console.warn(error.message); }
    };
    for (const event of events) process.once(event, onExit);
    proc.on('error', error => console.error('Tauri launch failed:', error.message));
    proc.on('close', code => {
      detach();
      setGlobalState(key, false);
      fs.rm(stage, { recursive: true, force: true }).catch(error => console.warn(error.message));
      if (code) {
        console.error(`${platform} exited with code ${code}. The native app is not running.`);
        if (options.once) process.exit(1);
      }
    });
  } else {
    await new Promise((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', code => code === 0 ? resolve() : reject(new Error(`${platform} ${action} exited with code ${code}`)));
    });
    if (action === 'init') return;
    const { collectArtifacts, collectMobileArtifacts } = fromApp('@meteorjs/tauri/artifacts.cjs');
    const destination = path.resolve(options.args[0], platform);
    const artifacts = mobile
      ? await collectMobileArtifacts(project, destination, os, args)
      : await collectArtifacts(bundleDir, destination);
    for (const artifact of artifacts) console.log(`${platform} artifact:`, artifact);
  }
}
