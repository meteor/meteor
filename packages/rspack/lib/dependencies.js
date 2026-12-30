/**
 * @module dependencies
 * @description Declares the Rspack-related npm dependencies the host Meteor app
 *              needs and delegates detection / install / warning to the generic
 *              engine in `tools-core/lib/deps`.
 *
 * The engine handles both modes:
 *   - `meteor.autoInstallDeps=true` (default): installs and prints a summary.
 *   - `meteor.autoInstallDeps=false`: warns with a copy-pasteable command.
 *
 * Do NOT gate these calls on `hasMeteorAppConfigAutoInstallDeps()` from
 * `rspack_plugin.js`. The engine owns that decision.
 */
import {
  DEFAULT_METEOR_RSPACK_REACT_REFRESH_VERSION,
  DEFAULT_METEOR_RSPACK_SWC_HELPERS_VERSION,
  DEFAULT_METEOR_RSPACK_SWC_CORE_VERSION,
  DEFAULT_RSDOCTOR_RSPACK_PLUGIN_VERSION,
} from './constants';

const {
  getGlobalState,
  setGlobalState,
} = require('meteor/tools-core/lib/global-state');
const {
  getMeteorAppDir,
  getMeteorAppNativePlatform,
  isMeteorAppCapacitor,
  isMeteorAppRun,
} = require('meteor/tools-core/lib/meteor');
const {
  checkNpmDependencyExists,
  checkNpmDependencyVersion,
} = require('meteor/tools-core/lib/npm');
const {
  ensurePackageDependencies,
  findInstalledDependencyRoot,
} = require('meteor/tools-core/lib/deps');

const {
  DEFAULT_RSPACK_VERSION,
  DEFAULT_RSPACK_DEV_SERVER_VERSION,
  DEFAULT_METEOR_RSPACK_VERSION,
  NATIVE_METEOR_RSPACK_VERSION,
  ELECTRON_METEOR_RSPACK_VERSION,
  DEFAULT_METEOR_RSPACK_REACT_HMR_VERSION,
  GLOBAL_STATE_KEYS,
} = require('./constants');

const RSPACK_DOCS_URL =
  'https://docs.meteor.com/about/modern-build-stack/rspack-bundler-integration#required-npm-dependencies';

function requiresRspack2NpmPeerMigration() {
  const appDir = getMeteorAppDir();
  return [
    '@rspack/cli',
    '@rspack/core',
    '@rspack/plugin-react-refresh',
  ].some((name) => checkNpmDependencyVersion(name, {
    cwd: appDir,
    versionRequirement: '2.0.0',
    semverCondition: 'lt',
    checkNodeModules: true,
  }));
}

/**
 * Ensures the core Rspack dependencies meet the minimum supported versions.
 * @returns {Promise<void>}
 */
export async function ensureRspackInstalled() {
  const nativeRun = isMeteorAppRun() && isMeteorAppCapacitor();
  const dependencies = [
    { name: '@rspack/cli', version: DEFAULT_RSPACK_VERSION, semverCondition: 'gte', dev: true },
    { name: '@rspack/core', version: DEFAULT_RSPACK_VERSION, semverCondition: 'gte', dev: true },
    { name: '@rspack/dev-server', version: DEFAULT_RSPACK_DEV_SERVER_VERSION, semverCondition: 'gte', dev: true },
    // The native preview is installed from a checkout until it is published.
    ...(nativeRun ? [] : [
      { name: '@meteorjs/rspack', version: DEFAULT_METEOR_RSPACK_VERSION, semverCondition: 'gte', dev: true },
    ]),
    { name: '@swc/core', version: DEFAULT_METEOR_RSPACK_SWC_CORE_VERSION, semverCondition: 'gte', dev: true },
    { name: '@swc/helpers', version: DEFAULT_METEOR_RSPACK_SWC_HELPERS_VERSION, semverCondition: 'gte', dev: false },
    { name: '@rsdoctor/rspack-plugin', version: DEFAULT_RSDOCTOR_RSPACK_PLUGIN_VERSION, semverCondition: 'gte', dev: true },
  ];

  await ensurePackageDependencies({
    packageId: 'rspack-core',
    packageLabel: 'Rspack',
    dependencies,
    docUrl: RSPACK_DOCS_URL,
    // npm otherwise retains Rspack 1.x peers from an existing lockfile and
    // rejects the coordinated, valid Rspack 2 upgrade. Fresh installs and
    // already-upgraded apps continue with normal peer validation.
    legacyPeerDeps: requiresRspack2NpmPeerMigration(),
  });

  if (nativeRun) {
    const electron = getMeteorAppNativePlatform('capacitor') === 'electron';
    const version = electron ? ELECTRON_METEOR_RSPACK_VERSION : NATIVE_METEOR_RSPACK_VERSION;
    // Check what Rspack will load after installation. The examples use
    // --no-save, so the declared range can still point at the stable release.
    const root = findInstalledDependencyRoot('@meteorjs/rspack', getMeteorAppDir());
    if (!root || !checkNpmDependencyVersion('@meteorjs/rspack', {
      cwd: root,
      versionRequirement: version,
      checkNodeModules: true,
    })) {
      throw new Error(
        `${electron ? 'Electron' : 'Capacitor'} development requires @meteorjs/rspack >= ${version}. ` +
        'Pack npm-packages/meteor-rspack from this Meteor checkout with npm pack ' +
        'and install it in your app with meteor npm install --save-dev <tarball>.'
      );
    }
  }
}

/**
 * Checks if React is installed and sets global state accordingly
 * Sets global state and environment variables based on React detection
 * @returns {Promise<void>} A promise that resolves when the check is complete
 */
export function checkReactInstalled() {
  // Skip if already checked
  if (getGlobalState(GLOBAL_STATE_KEYS.REACT_CHECKED, false)) {
    return;
  }

  const appDir = getMeteorAppDir();
  // Check if React is a dependency in the project
  const isReactInstalled = checkNpmDependencyExists('react', { cwd: appDir }) && !checkNpmDependencyExists('preact', { cwd: appDir });

  if (isReactInstalled) {
    // Set environment variable to indicate React is enabled
    process.env.METEOR_REACT_ENABLED = 'true';
  } else {
    process.env.METEOR_REACT_ENABLED = 'false';
  }

  // Mark as checked
  setGlobalState(GLOBAL_STATE_KEYS.REACT_CHECKED, true);

  return isReactInstalled;
}

/**
 * Ensures the Rspack React HMR dependencies meet the minimum supported versions.
 * @returns {Promise<void>}
 */
export async function ensureRspackReactInstalled() {
  const dependencies = [
    { name: '@rspack/plugin-react-refresh', version: DEFAULT_METEOR_RSPACK_REACT_HMR_VERSION, semverCondition: 'gte', dev: true },
    { name: 'react-refresh', version: DEFAULT_METEOR_RSPACK_REACT_REFRESH_VERSION, semverCondition: 'gte', dev: true },
  ];

  await ensurePackageDependencies({
    packageId: 'rspack-react',
    packageLabel: 'Rspack React',
    dependencies,
    docUrl: RSPACK_DOCS_URL,
  });
}

/**
 * Ensures the Rspack Doctor dependency meets the minimum supported version.
 * @returns {Promise<void>}
 */
export async function ensureRspackDoctorInstalled() {
  const dependencies = [
    { name: '@rsdoctor/rspack-plugin', version: DEFAULT_RSDOCTOR_RSPACK_PLUGIN_VERSION, semverCondition: 'gte', dev: true },
  ];

  await ensurePackageDependencies({
    packageId: 'rspack-doctor',
    packageLabel: 'Rspack Doctor',
    dependencies,
    docUrl: RSPACK_DOCS_URL,
  });
}

/**
 * Checks if TypeScript is installed and sets global state accordingly
 * Sets global state and environment variables based on TypeScript detection
 * @returns {boolean} Whether TypeScript is installed
 */
export function checkTypescriptInstalled() {
  // Skip if already checked
  if (getGlobalState(GLOBAL_STATE_KEYS.TYPESCRIPT_CHECKED, false)) {
    return;
  }

  const appDir = getMeteorAppDir();
  // Check if TypeScript is a dependency in the project
  const isTypescriptInstalled = checkNpmDependencyExists('typescript', { cwd: appDir });

  if (isTypescriptInstalled) {
    // Set environment variable to indicate TypeScript is enabled
    process.env.METEOR_TYPESCRIPT_ENABLED = 'true';
  } else {
    process.env.METEOR_TYPESCRIPT_ENABLED = 'false';
  }

  // Mark as checked
  setGlobalState(GLOBAL_STATE_KEYS.TYPESCRIPT_CHECKED, true);

  return isTypescriptInstalled;
}

/**
 * Checks if Angular is installed and sets global state accordingly
 * Sets global state and environment variables based on Angular detection
 * @returns {boolean} Whether Angular is installed
 */
export function checkAngularInstalled() {
  // Skip if already checked
  if (getGlobalState(GLOBAL_STATE_KEYS.ANGULAR_CHECKED, false)) {
    return;
  }

  const appDir = getMeteorAppDir();
  // Check if @nx/angular-rspack is a dependency in the project
  const isAngularInstalled = checkNpmDependencyExists('@nx/angular-rspack', { cwd: appDir });

  if (isAngularInstalled) {
    // Set environment variable to indicate Angular is enabled
    process.env.METEOR_ANGULAR_ENABLED = 'true';
  } else {
    process.env.METEOR_ANGULAR_ENABLED = 'false';
  }

  // Mark as checked
  setGlobalState(GLOBAL_STATE_KEYS.ANGULAR_CHECKED, true);

  return isAngularInstalled;
}
