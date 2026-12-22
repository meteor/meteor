import files from "../fs/files";
import { resolveModernConfig } from "./modern-config";
export { normalizeModernConfig, resolveModernConfig } from "./modern-config";

/**
 * @typedef {Object} MeteorConfig
 * @property {ReturnType<typeof resolveModernConfig>} [modern]
 */

/**
 * Global configuration object for Meteor.
 * @type {MeteorConfig | undefined}
 */
export let meteorConfig;

/**
 * Initializes the Meteor configuration based on the application directory.
 * Reads configuration from package.json if available, and applies environment variables.
 * 
 * @param {string|null} appDir - The application directory path. If null, only environment variables are used.
 * @returns {MeteorConfig} - The initialized Meteor configuration object.
 */
export function initMeteorConfig(appDir = process.cwd()) {
  let packageJson;
  if (appDir) {
    const packageJsonPath = files.pathJoin(appDir, 'package.json');
    if (!files.exists(packageJsonPath)) {
      setMeteorConfig({
        modern: resolveModernConfig(),
      });
      return meteorConfig;
    }
    const packageJsonFile = files.readFile(packageJsonPath, 'utf8');
    packageJson = JSON.parse(packageJsonFile);
  }
  setMeteorConfig({
    ...(packageJson?.meteor || {}),
    modern: {
      ...resolveModernConfig(packageJson?.meteor?.modern),
      ...(packageJson?.meteor?.verbose || packageJson?.meteor?.modern?.verbose) && { verbose: true },
    },
  });
  return meteorConfig;
}

/**
 * Gets the current Meteor configuration.
 * @returns {MeteorConfig | undefined} - The current Meteor configuration object.
 */
export function getMeteorConfig() {
  return meteorConfig;
}

/**
 * Sets the Meteor configuration to a new value.
 * @param {MeteorConfig | undefined} config - The new configuration object to set.
 */
export function setMeteorConfig(config) {
  meteorConfig = config;
}
