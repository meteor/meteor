import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { parseNpmMeteorManifest } from "./catalog/catalog-npm";
import * as packageVersionParser from "./package-version-parser";
import type {
  NpmMeteorPackageFormat,
  NpmPackageDescriptor,
  VersionRecord,
} from "./types";

const hasOwn = Object.prototype.hasOwnProperty;
const execFileAsync = promisify(execFile);

export interface RunNpmOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type RunNpmFn = (
  args: string[],
  options: RunNpmOptions
) => Promise<void> | void;

export interface InstallNpmMeteorPackageOptions {
  registry?: string;
  timeoutMs?: number;
  runNpm?: RunNpmFn;
}

export type InstallNpmMeteorPackageResult =
  | {
      ok: true;
      npmName: string;
      packageName: string;
      version: string;
      descriptor: NpmPackageDescriptor;
    }
  | {
      ok: false;
      error: string;
    };

export interface PackageSourceManifestInput {
  name: string;
  version?: string | null;
  metadata?: {
    summary?: string | null;
  } | null;
  npmDependencies?: Record<string, string> | null;
  npmDevDependencies?: Record<string, string> | null;
}

export interface GenerateNpmManifestOptions {
  packageDir: string;
  packageSource: PackageSourceManifestInput;
  npmName?: string | null;
  format?: NpmMeteorPackageFormat;
  packageJs?: string;
  isopackDir?: string;
  existingPackageJson?: Record<string, unknown> | null;
}

export type GenerateNpmManifestResult =
  | {
      ok: true;
      packageJson: Record<string, unknown>;
      descriptor: NpmPackageDescriptor;
    }
  | {
      ok: false;
      error: string;
    };

export interface WriteNpmManifestOptions
  extends Omit<
    GenerateNpmManifestOptions,
    "packageDir" | "existingPackageJson"
  > {
  dryRun?: boolean;
}

export type WriteNpmManifestResult =
  | {
      ok: true;
      packageJsonPath: string;
      packageJson: Record<string, unknown>;
      descriptor: NpmPackageDescriptor;
      wroteFile: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface TestPackageProjectContextLike {
  localCatalog: {
    getVersionBySourceRoot(sourceRoot: string): VersionRecord | null;
    getLatestVersion(name: string): VersionRecord | null;
  };
  npmCatalog?: {
    getLatestVersion(name: string): VersionRecord | null;
    getAllDescriptors(): NpmPackageDescriptor[];
  } | null;
}

export type ResolveTestPackageResult =
  | { ok: true; testName: string | null }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Return true when a CLI argument to `meteor add` is an npm specifier
 * (`npm:...`, `@scope/name`, `file:...`, or `*.tgz`).
 */
export function isNpmPackageSpecifier(arg: string): boolean {
  if (!arg || typeof arg !== "string") {
    return false;
  }
  if (arg.startsWith("cordova:")) {
    return false;
  }
  if (arg.startsWith("npm:") || arg.startsWith("file:")) {
    return true;
  }
  if (arg.endsWith(".tgz") || arg.endsWith(".tar.gz")) {
    return true;
  }
  return /^@[a-z0-9._-]+\/[a-z0-9._-]+(?:@.+)?$/i.test(arg);
}

/**
 * Strip an optional leading `npm:` prefix from a package specifier.
 */
export function stripNpmSpecifierPrefix(arg: string): string {
  return arg.startsWith("npm:") ? arg.slice("npm:".length) : arg;
}

/**
 * Extract the npm package name from a registry specifier when known ahead of
 * installation, or null for tarball/path specifiers (`file:...`, `*.tgz`).
 */
export function inferNpmPackageNameFromSpec(spec: string): string | null {
  const clean = stripNpmSpecifierPrefix(spec).trim();
  if (
    !clean ||
    clean.startsWith("file:") ||
    clean.startsWith("./") ||
    clean.startsWith("../") ||
    clean.startsWith("/") ||
    clean.endsWith(".tgz") ||
    clean.endsWith(".tar.gz")
  ) {
    return null;
  }

  if (clean.startsWith("@")) {
    const slashIdx = clean.indexOf("/");
    if (slashIdx === -1) return null;
    const atVersionIdx = clean.indexOf("@", slashIdx + 1);
    return atVersionIdx === -1 ? clean : clean.slice(0, atVersionIdx);
  }

  const atVersionIdx = clean.indexOf("@");
  return atVersionIdx === -1 ? clean : clean.slice(0, atVersionIdx);
}

async function defaultRunNpm(
  args: string[],
  options: RunNpmOptions
): Promise<void> {
  await execFileAsync("npm", args, {
    cwd: options.cwd,
    env: options.env,
    timeout: options.timeoutMs,
    encoding: "utf8",
  });
}

function readDependencyMap(pkgJson: Record<string, unknown>): Record<string, string> {
  const deps = pkgJson.dependencies;
  if (!isPlainObject(deps)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(deps)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function findInstalledPackageName(
  spec: string,
  beforeDeps: Record<string, string>,
  afterDeps: Record<string, string>
): string | null {
  const inferred = inferNpmPackageNameFromSpec(spec);
  if (inferred && hasOwn.call(afterDeps, inferred)) {
    return inferred;
  }

  for (const [name, version] of Object.entries(afterDeps)) {
    if (!hasOwn.call(beforeDeps, name) || beforeDeps[name] !== version) {
      return name;
    }
  }

  return inferred;
}

/**
 * Install an npm-packaged Meteor package into `appDir` and validate its
 * `package.json` `"meteor"` manifest.
 */
export async function installNpmMeteorPackage(
  appDir: string,
  npmSpec: string,
  options: InstallNpmMeteorPackageOptions = {}
): Promise<InstallNpmMeteorPackageResult> {
  const resolvedAppDir = path.resolve(appDir);
  const appPkgJsonPath = path.join(resolvedAppDir, "package.json");
  let createdPkgJson = false;

  if (!fs.existsSync(appPkgJsonPath)) {
    fs.writeFileSync(
      appPkgJsonPath,
      `${JSON.stringify(
        {
          name: path.basename(resolvedAppDir) || "meteor-app",
          private: true,
          dependencies: {},
        },
        null,
        2
      )}\n`,
      "utf8"
    );
    createdPkgJson = true;
  }

  let beforePkgJson: Record<string, unknown>;
  try {
    beforePkgJson = JSON.parse(
      fs.readFileSync(appPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Failed to parse ${appPkgJsonPath}: ${message}`,
    };
  }

  const beforeDeps = readDependencyMap(beforePkgJson);
  const cleanSpec = stripNpmSpecifierPrefix(npmSpec);
  const runNpm = options.runNpm || defaultRunNpm;
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.registry) {
    env.npm_config_registry = options.registry;
  }

  try {
    await runNpm(
      ["install", "--save", "--no-audit", "--no-fund", cleanSpec],
      {
        cwd: resolvedAppDir,
        env,
        timeoutMs: options.timeoutMs ?? 60_000,
      }
    );
  } catch (err) {
    if (createdPkgJson && fs.existsSync(appPkgJsonPath)) {
      fs.rmSync(appPkgJsonPath, { force: true });
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Failed to install npm package "${cleanSpec}": ${message}`,
    };
  }

  let afterPkgJson: Record<string, unknown>;
  try {
    afterPkgJson = JSON.parse(
      fs.readFileSync(appPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Failed to re-read ${appPkgJsonPath} after npm install: ${message}`,
    };
  }

  const afterDeps = readDependencyMap(afterPkgJson);
  const installedNpmName = findInstalledPackageName(
    cleanSpec,
    beforeDeps,
    afterDeps
  );
  if (!installedNpmName) {
    return {
      ok: false,
      error: `Installed "${cleanSpec}", but could not determine the npm package name in ${appPkgJsonPath}.`,
    };
  }

  const installedDir = path.join(
    resolvedAppDir,
    "node_modules",
    ...installedNpmName.split("/")
  );
  const installedPkgJsonPath = path.join(installedDir, "package.json");
  if (!fs.existsSync(installedPkgJsonPath)) {
    return {
      ok: false,
      error: `Installed "${installedNpmName}", but ${installedPkgJsonPath} is missing.`,
    };
  }

  const realInstalledDir = fs.realpathSync(installedDir);
  const rawInstalledPkgJson = fs.readFileSync(
    path.join(realInstalledDir, "package.json"),
    "utf8"
  );
  const parsedInstalledPkgJson = JSON.parse(rawInstalledPkgJson) as unknown;

  const manifestResult = parseNpmMeteorManifest(
    parsedInstalledPkgJson,
    realInstalledDir,
    {
      rawPkgJson: rawInstalledPkgJson,
      isWorkspaceSymlink: false,
    }
  );

  if (!manifestResult.ok) {
    if (manifestResult.skip) {
      return {
        ok: false,
        error:
          `npm package "${installedNpmName}" does not contain a "meteor" manifest in package.json ` +
          `and cannot be registered as a Meteor package.`,
      };
    }
    return { ok: false, error: manifestResult.error };
  }

  return {
    ok: true,
    npmName: installedNpmName,
    packageName: manifestResult.descriptor.packageName,
    version: manifestResult.descriptor.version,
    descriptor: manifestResult.descriptor,
  };
}

/**
 * Convert an Atmosphere package identifier (`owner:name` or `core`) to a
 * default npm package name (`@owner/name` or `core`).
 */
export function defaultNpmNameForMeteorPackage(packageName: string): string {
  const colonIdx = packageName.indexOf(":");
  if (colonIdx === -1) {
    return packageName;
  }
  const scope = packageName.slice(0, colonIdx);
  const name = packageName.slice(colonIdx + 1).replace(/:/g, "-");
  return `@${scope}/${name}`;
}

function mergeStringRecord(
  existing: unknown,
  additions: Record<string, string> | null | undefined
): Record<string, string> | undefined {
  const merged: Record<string, string> = {};
  if (isPlainObject(existing)) {
    for (const [k, v] of Object.entries(existing)) {
      if (typeof v === "string") {
        merged[k] = v;
      }
    }
  }
  if (additions) {
    for (const [k, v] of Object.entries(additions)) {
      merged[k] = v;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Generate a `package.json` payload for publishing an existing Meteor package
 * to npm, migrating `Npm.depends` / `Npm.devDepends` and validating `"meteor"`.
 */
export function generateNpmManifestFromPackageSource(
  options: GenerateNpmManifestOptions
): GenerateNpmManifestResult {
  const { packageDir, packageSource } = options;
  if (!packageSource.name) {
    return { ok: false, error: "Package name is required to generate npm manifest." };
  }

  try {
    packageVersionParser.validatePackageName(packageSource.name);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }

  const existing = isPlainObject(options.existingPackageJson)
    ? { ...options.existingPackageJson }
    : {};

  const npmName =
    (options.npmName && options.npmName.trim()) ||
    (typeof existing.name === "string" && existing.name.trim()) ||
    defaultNpmNameForMeteorPackage(packageSource.name);

  const rawVersion =
    (packageSource.version && packageSource.version !== "0.0.0"
      ? packageSource.version
      : null) ||
    (typeof existing.version === "string" && existing.version.trim()
      ? existing.version.trim()
      : null) ||
    "0.0.0";

  const format: NpmMeteorPackageFormat = options.format || "source";
  const meteorBlock: Record<string, unknown> = {
    packageName: packageSource.name,
    format,
  };
  if (format === "isopack") {
    meteorBlock.isopackDir = options.isopackDir || "./isopack";
  } else {
    meteorBlock.packageJs = options.packageJs || "./package.js";
  }

  const description =
    (typeof existing.description === "string" && existing.description) ||
    packageSource.metadata?.summary ||
    undefined;

  const dependencies = mergeStringRecord(
    existing.dependencies,
    packageSource.npmDependencies
  );
  const devDependencies = mergeStringRecord(
    existing.devDependencies,
    packageSource.npmDevDependencies
  );

  const packageJson: Record<string, unknown> = {
    ...existing,
    name: npmName,
    version: rawVersion,
    ...(description ? { description } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(devDependencies ? { devDependencies } : {}),
    meteor: meteorBlock,
  };

  const validation = parseNpmMeteorManifest(packageJson, packageDir);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.skip
        ? "Generated package.json is missing meteor metadata."
        : validation.error,
    };
  }

  return {
    ok: true,
    packageJson,
    descriptor: validation.descriptor,
  };
}

/**
 * Generate and optionally write `package.json` for a Meteor package directory.
 */
export function writeNpmManifestForPackage(
  packageDir: string,
  options: WriteNpmManifestOptions
): WriteNpmManifestResult {
  const resolvedDir = path.resolve(packageDir);
  const pkgJsonPath = path.join(resolvedDir, "package.json");
  let existingPackageJson: Record<string, unknown> | null = null;

  if (fs.existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as unknown;
      if (isPlainObject(parsed)) {
        existingPackageJson = parsed;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `Failed to parse existing ${pkgJsonPath}: ${message}`,
      };
    }
  }

  const generated = generateNpmManifestFromPackageSource({
    ...options,
    packageDir: resolvedDir,
    existingPackageJson,
  });

  if (!generated.ok) {
    return generated;
  }

  if (!options.dryRun) {
    fs.writeFileSync(
      pkgJsonPath,
      `${JSON.stringify(generated.packageJson, null, 2)}\n`,
      "utf8"
    );
  }

  return {
    ok: true,
    packageJsonPath: pkgJsonPath,
    packageJson: generated.packageJson,
    descriptor: generated.descriptor,
    wroteFile: !options.dryRun,
  };
}

/**
 * Determine whether a `meteor test-packages` argument refers to a filesystem
 * directory rather than an Atmosphere or scoped npm package name.
 */
export function isLocalPackagePathArg(
  arg: string,
  cwd: string = process.cwd()
): boolean {
  if (!arg || typeof arg !== "string") {
    return false;
  }
  if (
    arg.startsWith("./") ||
    arg.startsWith("../") ||
    arg.startsWith("/") ||
    /^[a-zA-Z]:[\\/]/.test(arg)
  ) {
    return true;
  }
  if (arg.startsWith("@")) {
    return fs.existsSync(path.resolve(cwd, arg));
  }
  return arg.includes("/") || arg.includes("\\");
}

/**
 * Resolve a `meteor test-packages` target from local paths, local package names,
 * or packages installed via `NpmCatalog` (by Meteor name or `@scope/pkg`).
 */
export function resolveTestPackageTarget(
  projectContext: TestPackageProjectContextLike,
  arg: string,
  options: {
    explicit?: boolean;
    pathResolve?: (p: string) => string;
    cwd?: string;
  } = {}
): ResolveTestPackageResult {
  const resolvePath = options.pathResolve || path.resolve;
  const isPath = isLocalPackagePathArg(arg, options.cwd);

  if (isPath) {
    const version = projectContext.localCatalog.getVersionBySourceRoot(
      resolvePath(arg)
    );
    if (!version) {
      return { ok: false, error: "Package not found in local catalog" };
    }
    return { ok: true, testName: version.testName || null };
  }

  if (arg.startsWith("@") && arg.includes("/")) {
    const npmCatalog = projectContext.npmCatalog;
    if (!npmCatalog) {
      return {
        ok: false,
        error: `Not a known local or npm package, cannot test: ${arg}`,
      };
    }
    const cleanSpec = stripNpmSpecifierPrefix(arg);
    const descriptor = npmCatalog
      .getAllDescriptors()
      .find((entry) => entry.npmName === cleanSpec);
    if (!descriptor) {
      return {
        ok: false,
        error: `Not a known local or npm package, cannot test: ${arg}`,
      };
    }
    const version = npmCatalog.getLatestVersion(descriptor.packageName);
    if (!version || !version.testName) {
      return options.explicit
        ? { ok: false, error: "Package has no tests" }
        : { ok: true, testName: null };
    }
    return { ok: true, testName: version.testName };
  }

  if (arg.includes("@")) {
    return {
      ok: false,
      error: `You may not specify versions for local packages: ${arg}`,
    };
  }

  const localVersion = projectContext.localCatalog.getLatestVersion(arg);
  if (localVersion) {
    if (!localVersion.testName && options.explicit) {
      return { ok: false, error: "Package has no tests" };
    }
    return { ok: true, testName: localVersion.testName || null };
  }

  const npmVersion = projectContext.npmCatalog?.getLatestVersion(arg) || null;
  if (npmVersion) {
    if (!npmVersion.testName && options.explicit) {
      return { ok: false, error: "Package has no tests" };
    }
    return { ok: true, testName: npmVersion.testName || null };
  }

  return { ok: false, error: "Not a known local package, cannot test" };
}
