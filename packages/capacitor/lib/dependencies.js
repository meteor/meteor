/** Declare Capacitor's host-app dependencies using the shared tools-core engine. */
const { detectMissingOrOutdatedDeps, ensurePackageDependencies } = require('meteor/tools-core/lib/deps');
const { getMeteorAppDir, getMeteorAppPackageJson, isMeteorAppUpdate } = require('meteor/tools-core/lib/meteor');
const fs = require('fs');
const path = require('path');
const semver = require('semver');
const {
  DEFAULT_CAPACITOR_VERSION,
  DEFAULT_METEOR_CAPACITOR_VERSION,
  ELECTRON_METEOR_CAPACITOR_VERSION,
  CAPACITOR_PLATFORMS,
  MOBILE_PLATFORMS,
  ELECTRON_PLATFORM_PACKAGE,
  ELECTRON_PLATFORM_VERSION,
} = require('./constants');

const BASE_DEPENDENCIES = [
  { name: '@capacitor/core', version: DEFAULT_CAPACITOR_VERSION, dev: false },
  { name: '@capacitor/cli', version: DEFAULT_CAPACITOR_VERSION, dev: true },
];

const PLATFORM_DEPENDENCIES = {
  android: { name: '@capacitor/android', version: DEFAULT_CAPACITOR_VERSION, dev: false },
  ios: { name: '@capacitor/ios', version: DEFAULT_CAPACITOR_VERSION, dev: false },
  electron: { name: ELECTRON_PLATFORM_PACKAGE, version: ELECTRON_PLATFORM_VERSION, dev: true, semverCondition: 'eq' },
};

export function getCapacitorDependenciesForPlatforms(platforms) {
  const selectedPlatforms = platforms
    ? Array.from(new Set(platforms)).filter(platform => CAPACITOR_PLATFORMS.includes(platform))
    : MOBILE_PLATFORMS;

  return [
    ...BASE_DEPENDENCIES,
    {
      name: '@meteorjs/capacitor',
      version: selectedPlatforms.includes('electron')
        ? ELECTRON_METEOR_CAPACITOR_VERSION : DEFAULT_METEOR_CAPACITOR_VERSION,
      dev: true,
    },
    ...selectedPlatforms.map(platform => PLATFORM_DEPENDENCIES[platform]),
  ].map(dependency => ({
    // Use the shared minimum-version policy, accepting either dependency section.
    semverCondition: 'gte',
    ...dependency,
    requireInstalled: true,
  }));
}

export function readInstalledPackage(appDir, name) {
  let directory = appDir;
  while (true) {
    const manifest = path.join(directory, 'node_modules', name, 'package.json');
    if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function validateCapacitorStack(dependencies, appDir, manifest) {
  const major = semver.major(DEFAULT_CAPACITOR_VERSION);
  const supported = `>=${major}.0.0 <${major + 1}.0.0`;
  const problems = [];
  for (const { name } of dependencies.filter(dep => dep.name.startsWith('@capacitor/'))) {
    for (const section of ['dependencies', 'devDependencies']) {
      const declared = manifest[section]?.[name];
      if (!declared) continue;
      const local = /^(file|link|portal|workspace):/.test(declared);
      if (!local && (!semver.validRange(declared) ||
          !semver.satisfies(semver.minVersion(declared), supported) ||
          semver.intersects(declared, `<${major}.0.0 || >=${major + 1}.0.0`))) {
        problems.push(`${name} declares ${declared}; use a range within Capacitor ${major}`);
      }
    }
    const installed = readInstalledPackage(appDir, name);
    if (installed && !semver.satisfies(installed.version, supported)) {
      problems.push(`${name} has installed version ${installed.version}; install Capacitor ${major}`);
    }
  }
  // Plugin versions have independent numbering. Check their actual core peer.
  // Validate peers against the core version the shared installer will provide.
  const coreDependency = dependencies.find(dep => dep.name === '@capacitor/core');
  const toInstall = new Set(detectMissingOrOutdatedDeps(dependencies, { cwd: appDir })
    .filter(dep => dep.status !== 'ok').map(dep => dep.name));
  const coreVersion = toInstall.has(coreDependency.name)
    ? coreDependency.version
    : readInstalledPackage(appDir, coreDependency.name).version;
  const names = new Set([
    ...Object.keys(manifest.dependencies || {}),
    ...Object.keys(manifest.devDependencies || {}),
  ]);
  for (const name of names) {
    // The managed installer replaces these packages along with their old peer declarations.
    if (toInstall.has(name)) continue;
    const peer = readInstalledPackage(appDir, name)?.peerDependencies?.['@capacitor/core'];
    if (peer && !semver.satisfies(coreVersion, peer)) {
      problems.push(`${name} requires @capacitor/core ${peer}; choose a Capacitor ${major} compatible release`);
    }
  }
  if (problems.length) {
    throw new Error(`Meteor manages Capacitor ${major}.\n${problems.join('\n')}\n` +
      'Choose matching packages, or set meteor.capacitor.autoManageDeps to false in package.json to maintain your own stack.');
  }
}

export async function ensureCapacitorInstalled({ platforms = null } = {}) {
  const dependencies = getCapacitorDependenciesForPlatforms(platforms);
  const appDir = getMeteorAppDir();
  const manifest = getMeteorAppPackageJson(appDir);
  if (manifest.meteor?.capacitor?.autoManageDeps === false) {
    // update --npm still updates other tools. Only native commands need the installed stack.
    if (!isMeteorAppUpdate()) {
      const missing = dependencies.filter(dep => !readInstalledPackage(appDir, dep.name));
      if (missing.length) {
        throw new Error('Install the app-managed Capacitor dependencies before running a native command: ' +
          missing.map(dep => dep.name).join(', '));
      }
    }
    return { mode: 'unmanaged', changes: [], installed: false, installCommands: [] };
  }
  validateCapacitorStack(dependencies, appDir, manifest);
  return ensurePackageDependencies({
    // A later platform request in the same command needs its own check.
    packageId: `capacitor:${dependencies.map(dep => dep.name).sort().join(',')}`,
    packageLabel: 'Capacitor',
    dependencies,
    docUrl: 'https://docs.meteor.com/about/native-stack/capacitor-mobile',
  });
}
