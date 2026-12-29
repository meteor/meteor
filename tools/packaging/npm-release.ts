import * as fs from "fs";
import Module from "module";
import * as path from "path";
import { isValidNpmPackageName, toOsPath } from "./catalog/catalog-npm";
import type {
  NpmPackageDescriptor,
  ReleaseManifest,
  VersionRecord,
} from "./types";

export const CORE_NPM_SCOPE = "@meteorjs";
export const DEFAULT_RELEASE_NPM_NAME = "@meteorjs/release";

export interface NpmReleaseManifest extends ReleaseManifest {
  npmPackages?: Record<string, string>;
}

export interface GenerateNpmReleaseManifestOptions {
  track?: string;
  version: string;
  tool: string;
  packages: Record<string, string>;
  upgraders?: string[];
  recommended?: boolean;
  npmName?: string;
  coreScope?: string;
}

export interface LoadedNpmRelease {
  name: string;
  manifest: NpmReleaseManifest;
  npmName: string;
  sourceRoot: string;
}

const hasOwn = Object.prototype.hasOwnProperty;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Map a Meteor package identifier to its official or scoped npm package name.
 */
export function defaultCoreNpmPackageName(
  packageName: string,
  scope: string = CORE_NPM_SCOPE
): string {
  const colonIdx = packageName.indexOf(":");
  if (colonIdx === -1) {
    return `${scope}/pkg-${packageName}`;
  }
  const owner = packageName.slice(0, colonIdx);
  const name = packageName.slice(colonIdx + 1).replace(/:/g, "-");
  return `@${owner}/${name}`;
}

/**
 * Build a publishable npm release package manifest (`package.json` +
 * `meteorRelease`) pinning core packages and `meteor-tool`.
 */
export function generateNpmReleaseManifest(
  options: GenerateNpmReleaseManifestOptions
): {
  packageJson: Record<string, unknown>;
  releaseManifest: NpmReleaseManifest;
} {
  const track = options.track || "METEOR";
  const scope = options.coreScope || CORE_NPM_SCOPE;
  const npmPackages: Record<string, string> = {};

  for (const meteorPkgName of Object.keys(options.packages)) {
    npmPackages[meteorPkgName] = defaultCoreNpmPackageName(meteorPkgName, scope);
  }

  const releaseManifest: NpmReleaseManifest = {
    track,
    version: options.version,
    tool: options.tool,
    packages: { ...options.packages },
    npmPackages,
    ...(options.upgraders ? { upgraders: [...options.upgraders] } : {}),
    ...(options.recommended !== undefined
      ? { recommended: options.recommended }
      : {}),
  };

  const packageJson: Record<string, unknown> = {
    name: options.npmName || DEFAULT_RELEASE_NPM_NAME,
    version: options.version,
    description: `Meteor release manifest for ${track}@${options.version}`,
    meteorRelease: releaseManifest,
  };

  return { packageJson, releaseManifest };
}

function resolveDepPkgJsonPath(
  depName: string,
  rawFromPkgJsonPath: string
): string | null {
  if (!isValidNpmPackageName(depName)) {
    return null;
  }
  const fromPkgJsonPath = toOsPath(rawFromPkgJsonPath);
  const depSegments = depName.split("/");
  let dir = path.dirname(fromPkgJsonPath);
  while (true) {
    const expectedPkgDir = path.join(dir, "node_modules", ...depSegments);
    const candidate = path.join(expectedPkgDir, "package.json");
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      try {
        const realPkgDir = fs.realpathSync(expectedPkgDir);
        const realCandidate = fs.realpathSync(candidate);
        const rel = path.relative(realPkgDir, realCandidate);
        if (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
          return candidate;
        }
      } catch {
        // Ignore broken symlinks.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  try {
    const scopedRequire = Module.createRequire(fromPkgJsonPath);
    return scopedRequire.resolve(`${depName}/package.json`);
  } catch {
    return null;
  }
}

function parseNormalizedReleaseTarget(
  requestedReleaseName: string | null | undefined
): string | null {
  if (!requestedReleaseName) {
    return null;
  }
  const parts = requestedReleaseName.split("@");
  if (parts.length === 1) {
    return `METEOR@${parts[0]}`;
  }
  if (parts.length === 2) {
    return `${parts[0]}@${parts[1]}`;
  }
  return null;
}

/**
 * Load a Meteor release manifest from an installed npm package declaring
 * `"meteorRelease"` in its `package.json`.
 */
export function loadReleaseManifestFromNpm(
  projectDir: string | null | undefined,
  requestedReleaseName?: string | null
): LoadedNpmRelease | null {
  if (!projectDir) {
    return null;
  }

  const resolvedProjectDir = path.resolve(toOsPath(projectDir));
  const rootPkgJsonPath = path.join(resolvedProjectDir, "package.json");
  if (!fs.existsSync(rootPkgJsonPath)) {
    return null;
  }

  let rootPkg: Record<string, unknown>;
  try {
    rootPkg = JSON.parse(
      fs.readFileSync(rootPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
  } catch {
    return null;
  }

  const depNames = new Set<string>();
  for (const field of ["dependencies", "devDependencies"] as const) {
    const map = rootPkg[field];
    if (isPlainObject(map)) {
      for (const name of Object.keys(map)) {
        depNames.add(name);
      }
    }
  }

  const targetName = parseNormalizedReleaseTarget(requestedReleaseName);

  for (const depName of depNames) {
    const pkgJsonPath = resolveDepPkgJsonPath(depName, rootPkgJsonPath);
    if (!pkgJsonPath) {
      continue;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(
        fs.readFileSync(pkgJsonPath, "utf8")
      ) as Record<string, unknown>;
    } catch {
      continue;
    }

    const rawRelease = parsed.meteorRelease;
    if (!isPlainObject(rawRelease)) {
      continue;
    }

    const track =
      typeof rawRelease.track === "string" && rawRelease.track
        ? rawRelease.track
        : "METEOR";
    const version =
      typeof rawRelease.version === "string" ? rawRelease.version : "";
    const tool = typeof rawRelease.tool === "string" ? rawRelease.tool : "";
    if (!version || !tool || !isPlainObject(rawRelease.packages)) {
      continue;
    }

    const fullName = `${track}@${version}`;
    if (targetName && fullName !== targetName) {
      continue;
    }

    const packages: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawRelease.packages)) {
      if (typeof v === "string") {
        packages[k] = v;
      }
    }

    const manifest: NpmReleaseManifest = {
      ...(rawRelease as Partial<NpmReleaseManifest>),
      track,
      version,
      tool,
      packages,
    };

    const realSourceRoot = fs.realpathSync(path.dirname(pkgJsonPath));
    return {
      name: fullName,
      manifest,
      npmName: typeof parsed.name === "string" ? parsed.name : depName,
      sourceRoot: realSourceRoot,
    };
  }

  return null;
}

/**
 * Determine whether top-level npm Meteor packages should auto-activate without
 * being listed in `.meteor/packages`.
 */
export function isAutoActivateNpmPackagesEnabled(
  projectDir: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (
    env.METEOR_NPM_AUTO_ACTIVATE === "1" ||
    env.METEOR_NPM_AUTO_ACTIVATE === "true"
  ) {
    return true;
  }

  if (!projectDir) {
    return false;
  }
  const rootPkgJsonPath = path.join(path.resolve(toOsPath(projectDir)), "package.json");
  if (!fs.existsSync(rootPkgJsonPath)) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      fs.readFileSync(rootPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
    return (
      isPlainObject(parsed.meteor) &&
      parsed.meteor.autoActivateNpmPackages === true
    );
  } catch {
    return false;
  }
}

/**
 * Return non-test Meteor package names declared as top-level `dependencies`
 * in `<projectDir>/package.json` when auto-activation is enabled.
 */
export function getAutoActivatedNpmPackages(
  projectDir: string | null | undefined,
  npmCatalog:
    | {
        getAllDescriptors(): NpmPackageDescriptor[];
        getLatestVersion(name: string): VersionRecord | null;
      }
    | null
    | undefined,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (!projectDir || !npmCatalog) {
    return [];
  }
  if (!isAutoActivateNpmPackagesEnabled(projectDir, env)) {
    return [];
  }

  const rootPkgJsonPath = path.join(path.resolve(toOsPath(projectDir)), "package.json");
  if (!fs.existsSync(rootPkgJsonPath)) {
    return [];
  }

  let topLevelDeps: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(
      fs.readFileSync(rootPkgJsonPath, "utf8")
    ) as Record<string, unknown>;
    if (isPlainObject(parsed.dependencies)) {
      topLevelDeps = parsed.dependencies;
    }
  } catch {
    return [];
  }

  const activated: string[] = [];
  for (const descriptor of npmCatalog.getAllDescriptors()) {
    if (!hasOwn.call(topLevelDeps, descriptor.npmName)) {
      continue;
    }
    const versionRecord = npmCatalog.getLatestVersion(descriptor.packageName);
    if (versionRecord && versionRecord.isTest) {
      continue;
    }
    activated.push(descriptor.packageName);
  }

  return activated;
}
