const fs = require('node:fs');
const path = require('node:path');
const { defaultsFor, defineConfig } = require('./index.cjs');

function ensureProject(appDir, appId) {
  const dir = path.join(appDir, 'src-tauri');
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, 'tauri.conf.json'))) {
      throw new Error('Existing src-tauri needs a tauri.conf.json. Move it aside or integrate the Meteor scaffold manually.');
    }
    return dir;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json')));
  const local = path.join(appDir, '.meteor', 'local');
  fs.mkdirSync(local, { recursive: true });
  const staging = fs.mkdtempSync(path.join(local, 'tauri-scaffold-'));
  try {
    fs.cpSync(path.join(__dirname, 'skeleton'), staging, { recursive: true });
    const appDependency = path.join(appDir, 'node_modules', '@meteorjs', 'tauri', 'native');
    const nativePath = path.relative(dir, fs.existsSync(appDependency) ? appDependency : path.join(__dirname, 'native')).split(path.sep).join('/');
    const cargoFile = path.join(staging, 'Cargo.toml');
    const cargo = fs.readFileSync(cargoFile, 'utf8').replace('"../tauri-plugin-meteor-webapp"', JSON.stringify(nativePath));
    fs.writeFileSync(cargoFile, cargo);
    fs.writeFileSync(path.join(staging, '.gitignore'), '/target/\n/gen/\n');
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
  const overlay = path.join(appDir, 'tauri.config.cjs');
  if (!fs.existsSync(overlay)) return defaults;
  delete require.cache[require.resolve(overlay)];
  return require(overlay)({ ...context, defaults });
}

module.exports = { ensureProject, resolveConfig };
