import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import {
  CANONICAL_ISOPACK_SCHEMA_VERSION,
  detectWorkspaceSymlink,
  isValidNpmPackageName,
  parseNpmMeteorManifest,
  toOsPath,
} from "./catalog/catalog-npm";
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

function findBundledNpmCliJs(): string | null {
  const candidates = [
    path.resolve(
      path.dirname(process.execPath),
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js"
    ),
    path.resolve(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js"
    ),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function defaultRunNpm(
  args: string[],
  options: RunNpmOptions
): Promise<void> {
  const npmCliJs = findBundledNpmCliJs();
  if (npmCliJs) {
    await execFileAsync(process.execPath, [npmCliJs, ...args], {
      cwd: options.cwd,
      env: options.env,
      timeout: options.timeoutMs,
      encoding: "utf8",
    });
    return;
  }

  if (process.platform === "win32") {
    const quotedArgs = ["npm", ...args].map((arg) =>
      `"${String(arg).replace(/"/g, '\\"')}"`
    );
    await execFileAsync(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/s", "/c", quotedArgs.join(" ")],
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        encoding: "utf8",
        windowsVerbatimArguments: true,
      }
    );
    return;
  }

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
  afterDeps: Record<string, string>,
  resolvedAppDir?: string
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

  const clean = stripNpmSpecifierPrefix(spec).trim();
  const normalizedFileSpec = clean.startsWith("file:")
    ? clean
    : `file:${clean}`;
  for (const [name, version] of Object.entries(afterDeps)) {
    if (version === clean || version === normalizedFileSpec) {
      return name;
    }
  }

  if (
    resolvedAppDir &&
    clean &&
    !clean.endsWith(".tgz") &&
    !clean.endsWith(".tar.gz")
  ) {
    const rawTargetDir = clean.startsWith("file:")
      ? clean.slice("file:".length)
      : clean;
    const candidatePkgJson = path.resolve(
      resolvedAppDir,
      rawTargetDir,
      "package.json"
    );
    if (fs.existsSync(candidatePkgJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidatePkgJson, "utf8")) as {
          name?: unknown;
        };
        if (
          typeof parsed.name === "string" &&
          hasOwn.call(afterDeps, parsed.name)
        ) {
          return parsed.name;
        }
      } catch {
        // Ignore unreadable local target package.json.
      }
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
  const resolvedAppDir = path.resolve(toOsPath(appDir));
  const appPkgJsonPath = path.join(resolvedAppDir, "package.json");
  const appLockfilePath = path.join(resolvedAppDir, "package-lock.json");

  const hadPkgJson = fs.existsSync(appPkgJsonPath);
  const pkgJsonBackup = hadPkgJson
    ? fs.readFileSync(appPkgJsonPath, "utf8")
    : null;
  const hadLockfile = fs.existsSync(appLockfilePath);
  const lockfileBackup = hadLockfile
    ? fs.readFileSync(appLockfilePath, "utf8")
    : null;

  const restorePackageFiles = (): void => {
    if (pkgJsonBackup !== null) {
      fs.writeFileSync(appPkgJsonPath, pkgJsonBackup, "utf8");
    } else if (fs.existsSync(appPkgJsonPath)) {
      fs.rmSync(appPkgJsonPath, { force: true });
    }
    if (lockfileBackup !== null) {
      fs.writeFileSync(appLockfilePath, lockfileBackup, "utf8");
    } else if (fs.existsSync(appLockfilePath)) {
      fs.rmSync(appLockfilePath, { force: true });
    }
  };

  if (!hadPkgJson) {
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
  }

  let beforePkgJson: Record<string, unknown>;
  try {
    beforePkgJson = JSON.parse(
      fs.readFileSync(appPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
  } catch (err) {
    restorePackageFiles();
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
    restorePackageFiles();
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
    restorePackageFiles();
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
    afterDeps,
    resolvedAppDir
  );
  if (!installedNpmName || !isValidNpmPackageName(installedNpmName)) {
    restorePackageFiles();
    return {
      ok: false,
      error: `Installed "${cleanSpec}", but could not determine a valid npm package name in ${appPkgJsonPath}.`,
    };
  }

  const installedDir = path.join(
    resolvedAppDir,
    "node_modules",
    ...installedNpmName.split("/")
  );
  const installedPkgJsonPath = path.join(installedDir, "package.json");
  if (!fs.existsSync(installedPkgJsonPath)) {
    restorePackageFiles();
    return {
      ok: false,
      error: `Installed "${installedNpmName}", but ${installedPkgJsonPath} is missing.`,
    };
  }

  let realInstalledDir: string;
  let rawInstalledPkgJson: string;
  let parsedInstalledPkgJson: unknown;
  try {
    realInstalledDir = fs.realpathSync(installedDir);
    rawInstalledPkgJson = fs.readFileSync(
      path.join(realInstalledDir, "package.json"),
      "utf8"
    );
    parsedInstalledPkgJson = JSON.parse(rawInstalledPkgJson) as unknown;
  } catch (err) {
    restorePackageFiles();
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Installed "${installedNpmName}", but failed to read ${installedPkgJsonPath}: ${message}`,
    };
  }

  const manifestResult = parseNpmMeteorManifest(
    parsedInstalledPkgJson,
    realInstalledDir,
    {
      rawPkgJson: rawInstalledPkgJson,
      isWorkspaceSymlink: detectWorkspaceSymlink(installedDir, realInstalledDir),
    }
  );

  if (!manifestResult.ok) {
    restorePackageFiles();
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

const NPM_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/**
 * Generate a `package.json` payload for publishing an existing Meteor package
 * to npm, migrating `Npm.depends` / `Npm.devDepends` and validating `"meteor"`.
 */
export function generateNpmManifestFromPackageSource(
  options: GenerateNpmManifestOptions
): GenerateNpmManifestResult {
  const { packageDir, packageSource } = options;
  const resolvedPackageDir = path.resolve(toOsPath(packageDir));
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

  if (!NPM_SEMVER_RE.test(rawVersion)) {
    return {
      ok: false,
      error:
        `Package version "${rawVersion}" is not a valid npm semver version. ` +
        `Map Meteor wrap numbers (e.g. 1.2.3_1) to an npm-compatible version in package.json first.`,
    };
  }

  const format: NpmMeteorPackageFormat = options.format || "source";
  const meteorBlock: Record<string, unknown> = {
    packageName: packageSource.name,
    format,
  };
  if (format === "isopack") {
    meteorBlock.isopackDir = options.isopackDir || "./isopack";
    meteorBlock.schemaVersion = CANONICAL_ISOPACK_SCHEMA_VERSION;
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

  const validation = parseNpmMeteorManifest(packageJson, resolvedPackageDir);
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
  if (!arg || typeof arg !== "string" || arg.startsWith("npm:")) {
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
  const normalizedCwd = toOsPath(cwd);
  if (arg.startsWith("@")) {
    return fs.existsSync(path.resolve(normalizedCwd, arg));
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

  const cleanSpec = stripNpmSpecifierPrefix(arg);
  if (
    arg.startsWith("npm:") ||
    (cleanSpec.startsWith("@") && cleanSpec.includes("/"))
  ) {
    const npmCatalog = projectContext.npmCatalog;
    if (!npmCatalog) {
      return {
        ok: false,
        error: `Not a known local or npm package, cannot test: ${arg}`,
      };
    }
    const descriptor = npmCatalog
      .getAllDescriptors()
      .find(
        (entry) =>
          !entry.packageName.startsWith("local-test:") &&
          entry.npmName === cleanSpec
      );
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
