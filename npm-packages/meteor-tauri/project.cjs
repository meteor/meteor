const fs = require('node:fs');
const path = require('node:path');
const { defaultsFor, defineConfig } = require('./index.cjs');

function workspace(appDir, localDir = process.env.METEOR_LOCAL_DIR) {
  return path.resolve(appDir, localDir || '.meteor/local', 'tauri');
}

function ensureProject(appDir, appId) {
  const dir = path.join(appDir, 'src-tauri');
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, 'tauri.conf.json'))) {
      throw new Error('Existing src-tauri needs a tauri.conf.json. Move it aside or integrate the Meteor scaffold manually.');
    }
    return dir;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json')));
  // The final rename must stay on the same filesystem as the app, even
  // when METEOR_LOCAL_DIR points at an external build cache.
  const local = path.join(appDir, '.meteor');
  fs.mkdirSync(local, { recursive: true });
  const staging = fs.mkdtempSync(path.join(local, 'tauri-scaffold-'));
  try {
    fs.cpSync(path.join(__dirname, 'skeleton'), staging, { recursive: true });
    const appDependency = path.join(appDir, 'node_modules', '@meteorjs', 'tauri', 'native');
    const nativePath = path.relative(dir, fs.existsSync(appDependency) ? appDependency : path.join(__dirname, 'native')).split(path.sep).join('/');
    const cargoFile = path.join(staging, 'Cargo.toml');
    const cargo = fs.readFileSync(cargoFile, 'utf8').replace('"../tauri-plugin-meteor-webapp"', JSON.stringify(nativePath));
    fs.writeFileSync(cargoFile, cargo);
    fs.writeFileSync(path.join(staging, '.gitignore'), '/target/\n/gen/schemas/\n');
    const defaults = defaultsFor({ name: (pkg.name || path.basename(appDir)).split('/').pop(),
      version: pkg.version || '0.1.0', appId });
    fs.writeFileSync(path.join(staging, 'tauri.conf.json'), JSON.stringify(defaults, null, 2) + '\n');
    // Debian installs the executable and icons into system-wide directories.
    fs.writeFileSync(path.join(staging, 'tauri.linux.conf.json'),
      JSON.stringify({ mainBinaryName: defaults.identifier }, null, 2) + '\n');
    fs.renameSync(staging, dir);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return dir;
}

function resolveConfig(appDir, context) {
  const file = path.join(appDir, 'src-tauri', 'tauri.conf.json');
  let defaults = JSON.parse(fs.readFileSync(file, 'utf8'));
  const platform = context.platform.replace(/^tauri-/, '');
  const platformFile = path.join(path.dirname(file), 'tauri.' + platform + '.conf.json');
  if (fs.existsSync(platformFile)) {
    defaults = defineConfig(JSON.parse(fs.readFileSync(platformFile, 'utf8')))({ defaults });
  }
  if (defaults.bundle?.targets === undefined) {
    const format = { macos: 'app', windows: 'nsis', linux: 'deb' }[platform];
    if (format) defaults.bundle = { ...defaults.bundle, targets: [format] };
  }
  const mobile = platform === 'android' || platform === 'ios';
  const application = path.join(context.workspace || workspace(appDir), mobile ? platform : '', 'application');
  const source = path.relative(path.dirname(file), application).split(path.sep).join('/');
  const original = '../.meteor/local/tauri/application/';
  const resources = defaults.bundle?.resources;
  if (resources?.[original] === 'application/' && (mobile || source + '/' !== original)) {
    // --config is a JSON Merge Patch. Omitting the key would keep the
    // original resource in Tauri when the app has other resources too.
    resources[original] = null;
    if (!mobile) resources[source + '/'] = 'application/';
    else if (Object.keys(resources).length === 1) defaults.bundle.resources = [];
  }
  if (mobile) {
    // The iOS simulator shares the host's network namespace. Keep the two
    // webviews on different origins and grant IPC only to the matching one.
    const main = defaults.app?.windows?.find(w => (w.label || 'main') === 'main');
    if (!main?.url) throw new Error('The main Tauri window needs a loopback URL.');
    const url = new URL(main.url);
    const desktop = url.origin;
    url.port = String(48000 + Number(url.port) % 16000);
    main.url = url.href;
    for (const capability of defaults.app.security?.capabilities || []) {
      if (capability.remote?.urls) {
        capability.remote.urls = capability.remote.urls.map(value =>
          value === desktop + '/*' ? url.origin + '/*' : value);
      }
    }
    // Use Tauri's asset table instead of trying to open Android APK assets
    // as filesystem paths. Overrides must not bring back the desktop copy.
    defaults.build = { ...defaults.build, frontendDist: source };
  }
  const overlay = path.join(appDir, 'tauri.config.cjs');
  if (!fs.existsSync(overlay)) return defaults;
  delete require.cache[require.resolve(overlay)];
  return require(overlay)({ ...context, defaults });
}

module.exports = { ensureProject, resolveConfig, workspace };
