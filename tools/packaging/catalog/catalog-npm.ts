import * as crypto from "crypto";
import * as fs from "fs";
import Module from "module";
import * as path from "path";
import * as packageVersionParser from "../package-version-parser";
import type {
  BuildmessageBoundary,
  Catalog,
  NpmCatalogConflict,
  NpmMeteorPackageFormat,
  NpmPackageDescriptor,
  PackageDependencyConstraint,
  PackageRecord,
  PackageSourceLike,
  VersionRecord,
} from "../types";

const buildmessage =
  require("../../utils/buildmessage.js") as BuildmessageBoundary;
const PackageSource =
  require("../../isobuild/package-source.js") as new () => PackageSourceLike;

const hasOwn = Object.prototype.hasOwnProperty;

export interface NpmPackageEntry {
  descriptor: NpmPackageDescriptor;
  packageSource: PackageSourceLike | null;
  packageRecord: PackageRecord;
  versionRecord: VersionRecord;
}

export interface NpmCatalogInitializeOptions {
  projectDir?: string | null;
  buildingIsopackets?: boolean;
  buildingSelfTestCatalog?: boolean;
}

export type ParseNpmMeteorManifestResult =
  | { ok: true; descriptor: NpmPackageDescriptor }
  | { ok: false; skip: true }
  | { ok: false; skip: false; error: string };

interface RawPackageJson {
  name?: unknown;
  version?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
  meteor?: unknown;
}

interface RawIsopackJson {
  name?: unknown;
  version?: unknown;
  summary?: unknown;
  isTest?: unknown;
  debugOnly?: unknown;
  prodOnly?: unknown;
  testOnly?: unknown;
  devOnly?: unknown;
  plugins?: unknown[];
  builds?: Array<{ arch?: string; path?: string }>;
}

interface RawUnibuildJson {
  uses?: Array<{
    package?: string;
    constraint?: string | null;
    weak?: boolean;
    unordered?: boolean;
  }>;
  implies?: Array<{
    package?: string;
    constraint?: string | null;
    weak?: boolean;
    unordered?: boolean;
  }>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPathInsideOrEqual(parentDir: string, childPath: string): boolean {
  const rel = path.relative(parentDir, childPath);
  return (
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

function resolveContainedPath(
  packageDir: string,
  relativeTarget: string,
  fieldName: string
): { ok: true; resolvedPath: string } | { ok: false; error: string } {
  if (!relativeTarget || typeof relativeTarget !== "string") {
    return {
      ok: false,
      error: `Invalid "${fieldName}" in package.json "meteor" manifest: expected a non-empty relative path.`,
    };
  }
  if (path.isAbsolute(relativeTarget)) {
    return {
      ok: false,
      error: `Path "${fieldName}" (${relativeTarget}) must be relative to the package root.`,
    };
  }

  const normalizedPackageDir = path.resolve(packageDir);
  const resolved = path.resolve(normalizedPackageDir, relativeTarget);
  if (!isPathInsideOrEqual(normalizedPackageDir, resolved)) {
    return {
      ok: false,
      error: `Path "${fieldName}" (${relativeTarget}) escapes the package root.`,
    };
  }

  if (fs.existsSync(resolved) && fs.existsSync(normalizedPackageDir)) {
    const realRoot = fs.realpathSync(normalizedPackageDir);
    const realTarget = fs.realpathSync(resolved);
    if (!isPathInsideOrEqual(realRoot, realTarget)) {
      return {
        ok: false,
        error: `Path "${fieldName}" (${relativeTarget}) resolves outside the package root.`,
      };
    }
  }

  return { ok: true, resolvedPath: resolved };
}

/**
 * Determine whether an installed package path is a mutable workspace/link
 * symlink rather than a regular directory or pnpm store symlink.
 */
export function detectWorkspaceSymlink(
  linkPath: string,
  realPath: string
): boolean {
  let isSymlink = false;
  try {
    isSymlink = fs.lstatSync(linkPath).isSymbolicLink();
  } catch {
    isSymlink = false;
  }
  if (!isSymlink) {
    return false;
  }

  const realSegments = path.resolve(realPath).split(path.sep);
  return !realSegments.includes("node_modules");
}

/**
 * Validate and normalize the `"meteor"` manifest in an npm package's package.json.
 */
export function parseNpmMeteorManifest(
  pkgJson: unknown,
  packageDir: string,
  options: {
    rawPkgJson?: string;
    isWorkspaceSymlink?: boolean;
  } = {}
): ParseNpmMeteorManifestResult {
  if (!isPlainObject(pkgJson)) {
    return { ok: false, skip: true };
  }

  const raw = pkgJson as RawPackageJson;
  if (raw.meteor === undefined || raw.meteor === null) {
    return { ok: false, skip: true };
  }

  const npmName = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!npmName) {
    return {
      ok: false,
      skip: false,
      error: `Package at "${packageDir}" declares "meteor" metadata without a valid npm package "name".`,
    };
  }

  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!version) {
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" declares "meteor" metadata without a valid "version".`,
    };
  }
  try {
    packageVersionParser.parse(version);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" has invalid Meteor version "${version}": ${message}`,
    };
  }

  if (!isPlainObject(raw.meteor)) {
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" has invalid "meteor" manifest: expected an object.`,
    };
  }

  const packageName =
    typeof raw.meteor.packageName === "string"
      ? raw.meteor.packageName.trim()
      : "";
  if (!packageName) {
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" is missing "meteor.packageName".`,
    };
  }

  try {
    packageVersionParser.validatePackageName(packageName);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" has invalid "meteor.packageName" "${packageName}": ${message}`,
    };
  }

  const formatRaw =
    raw.meteor.format === undefined ? "source" : raw.meteor.format;
  if (formatRaw !== "source" && formatRaw !== "isopack") {
    return {
      ok: false,
      skip: false,
      error: `Package "${npmName}" has unsupported "meteor.format": ${String(formatRaw)}. Expected "source" or "isopack".`,
    };
  }
  const format: NpmMeteorPackageFormat = formatRaw;

  const hash = crypto.createHash("sha256");
  hash.update(npmName);
  hash.update("\0");
  hash.update(version);
  hash.update("\0");
  hash.update(options.rawPkgJson ?? JSON.stringify(pkgJson));

  let packageJsPath: string | null = null;
  let isopackDirPath: string | null = null;

  if (format === "source") {
    const packageJsField =
      raw.meteor.packageJs === undefined ? "./package.js" : raw.meteor.packageJs;
    if (typeof packageJsField !== "string") {
      return {
        ok: false,
        skip: false,
        error: `Package "${npmName}" has non-string "meteor.packageJs".`,
      };
    }
    const contained = resolveContainedPath(
      packageDir,
      packageJsField,
      "meteor.packageJs"
    );
    if (!contained.ok) {
      return { ok: false, skip: false, error: contained.error };
    }
    if (
      !fs.existsSync(contained.resolvedPath) ||
      !fs.statSync(contained.resolvedPath).isFile()
    ) {
      return {
        ok: false,
        skip: false,
        error: `Package "${npmName}" is missing package.js at "${packageJsField}".`,
      };
    }
    packageJsPath = contained.resolvedPath;
    hash.update("\0");
    hash.update(fs.readFileSync(packageJsPath));
  } else {
    const isopackDirField =
      raw.meteor.isopackDir === undefined ? "./isopack" : raw.meteor.isopackDir;
    if (typeof isopackDirField !== "string") {
      return {
        ok: false,
        skip: false,
        error: `Package "${npmName}" has non-string "meteor.isopackDir".`,
      };
    }
    const contained = resolveContainedPath(
      packageDir,
      isopackDirField,
      "meteor.isopackDir"
    );
    if (!contained.ok) {
      return { ok: false, skip: false, error: contained.error };
    }
    const isopackJsonPath = path.join(contained.resolvedPath, "isopack.json");
    if (
      !fs.existsSync(isopackJsonPath) ||
      !fs.statSync(isopackJsonPath).isFile()
    ) {
      return {
        ok: false,
        skip: false,
        error: `Package "${npmName}" is missing isopack.json in "${isopackDirField}".`,
      };
    }
    isopackDirPath = contained.resolvedPath;
    hash.update("\0");
    hash.update(fs.readFileSync(isopackJsonPath));
  }

  return {
    ok: true,
    descriptor: {
      packageName,
      npmName,
      version,
      format,
      sourceRoot: path.resolve(packageDir),
      packageJsPath,
      isopackDirPath,
      integrity: hash.digest("hex"),
      isWorkspaceSymlink: Boolean(options.isWorkspaceSymlink),
    },
  };
}

function collectDependencyNames(
  pkgJson: RawPackageJson,
  includeDev: boolean
): string[] {
  const names = new Set<string>();
  const addMap = (field: unknown): void => {
    if (!isPlainObject(field)) return;
    for (const key of Object.keys(field)) {
      names.add(key);
    }
  };
  addMap(pkgJson.dependencies);
  addMap(pkgJson.optionalDependencies);
  if (includeDev) {
    addMap(pkgJson.devDependencies);
  }
  return Array.from(names);
}

function resolveDependencyPackageJson(
  depName: string,
  fromPackageJsonPath: string,
  projectDir: string | null
): string | null {
  // Check node_modules hierarchy first so symlinks at the install path are preserved
  // (Module.createRequire.resolve follows symlinks to realpath).
  const depSegments = depName.split("/");
  const searchStarts = [path.dirname(fromPackageJsonPath)];
  if (projectDir && !searchStarts.includes(projectDir)) {
    searchStarts.push(projectDir);
  }

  for (const startDir of searchStarts) {
    let dir = startDir;
    while (true) {
      const candidate = path.join(dir, "node_modules", ...depSegments, "package.json");
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }

  try {
    const scopedRequire = Module.createRequire(fromPackageJsonPath);
    return scopedRequire.resolve(`${depName}/package.json`);
  } catch {
    return null;
  }
}

function extractIsopackVersionMetadata(
  isopackDirPath: string
): {
  summary: string | null;
  isTest: boolean;
  debugOnly: boolean;
  prodOnly: boolean;
  testOnly: boolean;
  devOnly: boolean;
  containsPlugins: boolean;
  dependencies: Record<string, PackageDependencyConstraint>;
} {
  const rawMain = JSON.parse(
    fs.readFileSync(path.join(isopackDirPath, "isopack.json"), "utf8")
  ) as Record<string, unknown>;
  const mainJson = (
    isPlainObject(rawMain["isopack-2"])
      ? rawMain["isopack-2"]
      : isPlainObject(rawMain["isopack-1"])
        ? rawMain["isopack-1"]
        : rawMain
  ) as RawIsopackJson;

  const dependencies: Record<string, PackageDependencyConstraint> = {};
  const builds = Array.isArray(mainJson.builds) ? mainJson.builds : [];

  for (const build of builds) {
    if (!build || typeof build.path !== "string" || typeof build.arch !== "string") {
      continue;
    }
    const buildJsonPath = path.resolve(isopackDirPath, build.path);
    if (
      !isPathInsideOrEqual(isopackDirPath, buildJsonPath) ||
      !fs.existsSync(buildJsonPath)
    ) {
      continue;
    }
    const unibuild = JSON.parse(
      fs.readFileSync(buildJsonPath, "utf8")
    ) as RawUnibuildJson;
    const entries = [
      ...(Array.isArray(unibuild.uses) ? unibuild.uses : []),
      ...(Array.isArray(unibuild.implies) ? unibuild.implies : []),
    ];
    for (const entry of entries) {
      if (!entry || typeof entry.package !== "string") continue;
      if (!hasOwn.call(dependencies, entry.package)) {
        dependencies[entry.package] = {
          constraint: entry.constraint ?? null,
          references: [],
        };
      }
      dependencies[entry.package].references.push({
        arch: build.arch,
        ...(entry.weak ? { weak: true } : {}),
        ...(entry.unordered ? { unordered: true } : {}),
      });
    }
  }

  return {
    summary: typeof mainJson.summary === "string" ? mainJson.summary : null,
    isTest: Boolean(mainJson.isTest),
    debugOnly: Boolean(mainJson.debugOnly),
    prodOnly: Boolean(mainJson.prodOnly),
    testOnly: Boolean(mainJson.testOnly),
    devOnly: Boolean(mainJson.devOnly),
    containsPlugins: Array.isArray(mainJson.plugins) && mainJson.plugins.length > 0,
    dependencies,
  };
}

/**
 * NpmCatalog discovers Meteor packages installed in `node_modules` via the
 * application's dependency graph (`package.json` `"meteor"` manifest) without
 * crawling arbitrary directories or requiring Atmosphere access.
 */
export class NpmCatalog implements Catalog {
  public packages: Record<string, NpmPackageEntry> = {};
  public initialized = false;
  public projectDir: string | null = null;
  private _conflicts: NpmCatalogConflict[] = [];
  private _errors: string[] = [];
  private _nextId = 1;

  toString(): string {
    return `NpmCatalog [projectDir=${JSON.stringify(this.projectDir)}]`;
  }

  async initialize(options: NpmCatalogInitializeOptions = {}): Promise<void> {
    this.packages = {};
    this._conflicts = [];
    this._errors = [];
    this._nextId = 1;
    this.projectDir = options.projectDir ? path.resolve(options.projectDir) : null;

    if (!this.projectDir) {
      this.initialized = true;
      return;
    }

    const rootPkgJsonPath = path.join(this.projectDir, "package.json");
    if (!fs.existsSync(rootPkgJsonPath)) {
      this.initialized = true;
      return;
    }

    let rootPkgJson: RawPackageJson;
    try {
      rootPkgJson = JSON.parse(
        fs.readFileSync(rootPkgJsonPath, "utf8")
      ) as RawPackageJson;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._recordError(`Failed to parse ${rootPkgJsonPath}: ${message}`, {
        file: rootPkgJsonPath,
      });
      this.initialized = true;
      return;
    }

    const visitedRealPkgJsons = new Set<string>();
    const queue: Array<{ fromPkgJsonPath: string; depNames: string[] }> = [
      {
        fromPkgJsonPath: rootPkgJsonPath,
        depNames: collectDependencyNames(rootPkgJson, true),
      },
    ];

    while (queue.length > 0) {
      const batch = queue.shift()!;
      for (const depName of batch.depNames) {
        const resolvedPkgJsonPath = resolveDependencyPackageJson(
          depName,
          batch.fromPkgJsonPath,
          this.projectDir
        );
        if (!resolvedPkgJsonPath) {
          continue;
        }

        const realPkgJsonPath = fs.realpathSync(resolvedPkgJsonPath);
        if (visitedRealPkgJsons.has(realPkgJsonPath)) {
          continue;
        }
        visitedRealPkgJsons.add(realPkgJsonPath);

        let rawPkgText: string;
        let parsedPkgJson: RawPackageJson;
        try {
          rawPkgText = fs.readFileSync(realPkgJsonPath, "utf8");
          parsedPkgJson = JSON.parse(rawPkgText) as RawPackageJson;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this._recordError(`Failed to parse ${realPkgJsonPath}: ${message}`, {
            file: realPkgJsonPath,
          });
          continue;
        }

        const linkPackageDir = path.dirname(resolvedPkgJsonPath);
        const realPackageDir = path.dirname(realPkgJsonPath);
        const isWorkspaceSymlink = detectWorkspaceSymlink(
          linkPackageDir,
          realPackageDir
        );

        const manifestResult = parseNpmMeteorManifest(
          parsedPkgJson,
          realPackageDir,
          {
            rawPkgJson: rawPkgText,
            isWorkspaceSymlink,
          }
        );

        if (!manifestResult.ok) {
          if (!manifestResult.skip) {
            this._recordError(manifestResult.error, { file: realPkgJsonPath });
          }
          continue;
        }

        const descriptor = manifestResult.descriptor;
        await this._registerPackage(descriptor, options);

        // Traverse transitive dependencies only for packages that participate in Meteor.
        queue.push({
          fromPkgJsonPath: realPkgJsonPath,
          depNames: collectDependencyNames(parsedPkgJson, false),
        });
      }
    }

    this.initialized = true;
  }

  private async _registerPackage(
    descriptor: NpmPackageDescriptor,
    options: NpmCatalogInitializeOptions
  ): Promise<void> {
    if (hasOwn.call(this.packages, descriptor.packageName)) {
      const existing = this.packages[descriptor.packageName].descriptor;
      if (existing.npmName !== descriptor.npmName) {
        const message =
          `Meteor package "${descriptor.packageName}" is claimed by both ` +
          `"${existing.npmName}" (${existing.sourceRoot}) and ` +
          `"${descriptor.npmName}" (${descriptor.sourceRoot}).`;
        this._conflicts.push({
          packageName: descriptor.packageName,
          kind: "duplicate-npm-package",
          existing: {
            npmName: existing.npmName,
            version: existing.version,
            sourceRoot: existing.sourceRoot,
          },
          conflicting: {
            npmName: descriptor.npmName,
            version: descriptor.version,
            sourceRoot: descriptor.sourceRoot,
          },
          message,
        });
        this._recordError(message, { file: descriptor.sourceRoot });
        return;
      }

      if (
        existing.version !== descriptor.version ||
        existing.integrity !== descriptor.integrity
      ) {
        const message =
          `Multiple versions of Meteor package "${descriptor.packageName}" ` +
          `(${existing.npmName}@${existing.version} and ${descriptor.npmName}@${descriptor.version}) ` +
          `are installed. Use package.json "overrides" or "resolutions" to enforce a single version.`;
        this._conflicts.push({
          packageName: descriptor.packageName,
          kind: "duplicate-version",
          existing: {
            npmName: existing.npmName,
            version: existing.version,
            sourceRoot: existing.sourceRoot,
          },
          conflicting: {
            npmName: descriptor.npmName,
            version: descriptor.version,
            sourceRoot: descriptor.sourceRoot,
          },
          message,
        });
        this._recordError(message, { file: descriptor.sourceRoot });
      }
      return;
    }

    if (descriptor.format === "isopack" && descriptor.isopackDirPath) {
      const meta = extractIsopackVersionMetadata(descriptor.isopackDirPath);
      this.packages[descriptor.packageName] = {
        descriptor,
        packageSource: null,
        packageRecord: {
          _id: `NPID${this._nextId++}`,
          name: descriptor.packageName,
          maintainers: null,
          lastUpdated: null,
        },
        versionRecord: {
          _id: `NVID${this._nextId++}`,
          packageName: descriptor.packageName,
          testName: null,
          version: descriptor.version,
          publishedBy: null,
          description: meta.summary,
          git: null,
          dependencies: meta.dependencies,
          source: null,
          lastUpdated: null,
          published: null,
          isTest: meta.isTest,
          debugOnly: meta.debugOnly,
          prodOnly: meta.prodOnly,
          testOnly: meta.testOnly,
          devOnly: meta.devOnly,
          deprecated: false,
          deprecatedMessage: null,
          containsPlugins: meta.containsPlugins,
        },
      };
      return;
    }

    await this._initSourceFromDescriptor(descriptor, options);
  }

  private async _initSourceFromDescriptor(
    descriptor: NpmPackageDescriptor,
    options: NpmCatalogInitializeOptions,
    definiteName?: string
  ): Promise<void> {
    const packageSource = new PackageSource();
    await packageSource.initFromPackageDir(descriptor.sourceRoot, {
      name: definiteName || descriptor.packageName,
      buildingIsopackets: Boolean(options.buildingIsopackets),
      buildingSelfTestCatalog: Boolean(options.buildingSelfTestCatalog),
      usePackageNodeModules: true,
      ...(descriptor.packageJsPath
        ? { packageJsPath: descriptor.packageJsPath }
        : {}),
    });

    if (buildmessage.jobHasMessages()) {
      return;
    }

    const name = packageSource.name;
    if (hasOwn.call(this.packages, name)) {
      return;
    }

    const dependencies = packageSource.getDependencyMetadata({
      logError: true,
    });
    if (buildmessage.jobHasMessages() || !dependencies) {
      return;
    }

    const resolvedVersion =
      packageSource.version && packageSource.version !== "0.0.0"
        ? packageSource.version
        : descriptor.version;

    const entryDescriptor: NpmPackageDescriptor =
      name === descriptor.packageName && resolvedVersion === descriptor.version
        ? descriptor
        : {
            ...descriptor,
            packageName: name,
            version: resolvedVersion,
          };

    this.packages[name] = {
      descriptor: entryDescriptor,
      packageSource,
      packageRecord: {
        _id: `NPID${this._nextId++}`,
        name,
        maintainers: null,
        lastUpdated: null,
      },
      versionRecord: {
        _id: `NVID${this._nextId++}`,
        packageName: name,
        testName: packageSource.testName,
        version: resolvedVersion,
        publishedBy: null,
        description: packageSource.metadata.summary,
        git: packageSource.metadata.git,
        dependencies,
        source: null,
        lastUpdated: null,
        published: null,
        isTest: packageSource.isTest,
        debugOnly: packageSource.debugOnly,
        prodOnly: packageSource.prodOnly,
        testOnly: packageSource.testOnly,
        devOnly: packageSource.devOnly,
        deprecated: packageSource.deprecated,
        deprecatedMessage: packageSource.deprecatedMessage,
        containsPlugins: packageSource.containsPlugins(),
      },
    };

    if (!packageSource.isTest && packageSource.testName) {
      await this._initSourceFromDescriptor(
        descriptor,
        options,
        packageSource.testName
      );
    }
  }

  private _recordError(message: string, options?: { file?: string }): void {
    this._errors.push(message);
    buildmessage.error(message, options);
  }

  private _requireInitialized(): void {
    if (!this.initialized) {
      throw new Error("npm catalog not initialized yet?");
    }
  }

  getConflicts(): NpmCatalogConflict[] {
    return [...this._conflicts];
  }

  getErrors(): string[] {
    return [...this._errors];
  }

  getAllPackageNames(): string[] {
    this._requireInitialized();
    return Object.keys(this.packages);
  }

  getAllNonTestPackageNames(): string[] {
    this._requireInitialized();
    return Object.keys(this.packages).filter(
      (name) => !this.packages[name].versionRecord.isTest
    );
  }

  getPackage(name: string): PackageRecord | null {
    this._requireInitialized();
    return hasOwn.call(this.packages, name)
      ? this.packages[name].packageRecord
      : null;
  }

  getSortedVersions(name: string): string[] {
    this._requireInitialized();
    return hasOwn.call(this.packages, name)
      ? [this.packages[name].versionRecord.version]
      : [];
  }

  getSortedVersionRecords(name: string): VersionRecord[] {
    this._requireInitialized();
    return hasOwn.call(this.packages, name)
      ? [this.packages[name].versionRecord]
      : [];
  }

  getVersion(name: string, version: string): VersionRecord | null {
    this._requireInitialized();
    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    const versionRecord = this.packages[name].versionRecord;
    return versionRecord.version === version ? versionRecord : null;
  }

  getLatestVersion(name: string): VersionRecord | null {
    this._requireInitialized();
    return hasOwn.call(this.packages, name)
      ? this.packages[name].versionRecord
      : null;
  }

  getPackageDescriptor(name: string): NpmPackageDescriptor | null {
    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    return this.packages[name].descriptor;
  }

  getPackageSource(name: string): PackageSourceLike | null {
    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    return this.packages[name].packageSource;
  }

  getAllDescriptors(): NpmPackageDescriptor[] {
    return Object.values(this.packages).map((entry) => entry.descriptor);
  }
}
