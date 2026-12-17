/**
 * Shared TypeScript contracts for Meteor's packaging layer.
 * Kept free of runtime imports to prevent circular dependencies across modules.
 */

export interface PackageDependencyReference {
  arch: string;
  weak?: boolean;
  unordered?: boolean;
}

export interface PackageDependencyConstraint {
  constraint?: string | null;
  references: PackageDependencyReference[];
}

export interface PackageRecord {
  _id: string;
  name: string;
  maintainers: unknown;
  lastUpdated: unknown;
}

export interface VersionRecord {
  _id?: string;
  packageName: string;
  testName?: string | null;
  version: string;
  publishedBy?: unknown;
  description?: string | null;
  git?: string | null;
  dependencies: Record<string, PackageDependencyConstraint>;
  source?: unknown;
  lastUpdated?: unknown;
  published?: unknown;
  isTest?: boolean;
  debugOnly?: boolean;
  prodOnly?: boolean;
  testOnly?: boolean;
  devOnly?: boolean;
  deprecated?: boolean;
  deprecatedMessage?: string | null;
  containsPlugins?: boolean;
}

export interface PackageSourceMetadata {
  summary?: string | null;
  git?: string | null;
}

export interface PackageSourceLike {
  name: string;
  version: string;
  sourceRoot: string;
  testName: string | null;
  isTest: boolean;
  debugOnly: boolean;
  prodOnly: boolean;
  testOnly: boolean;
  devOnly: boolean;
  deprecated: boolean;
  deprecatedMessage: string | null;
  metadata: PackageSourceMetadata;
  typesDir?: string | null;
  typesEntry?: string | null;
  typesModules?: Record<string, string> | null;
  initFromPackageDir(
    packageDir: string,
    options?: {
      name?: string;
      buildingIsopackets?: boolean;
      buildingSelfTestCatalog?: boolean;
      usePackageNodeModules?: boolean;
      packageJsPath?: string;
    }
  ): Promise<void>;
  getDependencyMetadata(options?: {
    logError?: boolean;
    skipWeak?: boolean;
    skipUnordered?: boolean;
  }): Record<string, PackageDependencyConstraint> | null;
  containsPlugins(): boolean;
  getPackagesToLoadFirst?(packageMap: unknown): string[];
}

export type MaybePromise<T> = T | Promise<T>;

/**
 * Common catalog contract implemented by LocalCatalog, RemoteCatalog,
 * LayeredCatalog, and future NpmCatalog.
 */
export interface Catalog {
  getAllPackageNames(options?: Record<string, unknown>): MaybePromise<string[]>;
  getPackage(
    name: string,
    options?: Record<string, unknown>
  ): MaybePromise<PackageRecord | null>;
  getSortedVersions(name: string): MaybePromise<string[]>;
  getSortedVersionRecords(name: string): MaybePromise<VersionRecord[]>;
  getVersion(
    name: string,
    version: string
  ): MaybePromise<VersionRecord | null>;
  getLatestVersion(
    name: string
  ): MaybePromise<VersionRecord | null>;
}

export type NpmMeteorPackageFormat = "source" | "isopack";

export interface NpmMeteorManifest {
  packageName: string;
  format?: NpmMeteorPackageFormat;
  packageJs?: string;
  isopackDir?: string;
  schemaVersion?: number;
}

export interface NpmPackageDescriptor {
  packageName: string;
  npmName: string;
  version: string;
  format: NpmMeteorPackageFormat;
  sourceRoot: string;
  packageJsPath: string | null;
  isopackDirPath: string | null;
  schemaVersion?: number;
  integrity: string;
  isWorkspaceSymlink: boolean;
}

export interface NpmCatalogConflict {
  packageName: string;
  kind: "duplicate-npm-package" | "duplicate-version" | "trust-mismatch";
  existing: {
    npmName: string;
    version: string;
    sourceRoot: string;
  };
  conflicting: {
    npmName: string;
    version: string;
    sourceRoot: string;
  };
  message: string;
}

export interface LocalPackageMapEntry {
  kind: "local";
  version: string;
  packageSource: PackageSourceLike;
}

export interface NpmPackageMapEntry {
  kind: "npm";
  version: string;
  npmName: string;
  format: NpmMeteorPackageFormat;
  sourceRoot: string;
  isopackDirPath: string | null;
  integrity: string;
  isWorkspaceSymlink: boolean;
  packageSource: PackageSourceLike | null;
}

export interface VersionedPackageMapEntry {
  kind: "versioned";
  version: string;
  packageSource: null;
}

export type PackageMapEntry =
  | LocalPackageMapEntry
  | NpmPackageMapEntry
  | VersionedPackageMapEntry;

export type PackageMapJSONEntry =
  | { kind: "local"; sourceRoot: string }
  | {
      kind: "npm";
      npmName: string;
      version: string;
      sourceRoot: string;
      integrity: string;
    }
  | { kind: "versioned"; version: string };

export interface ReleaseManifest {
  tool: string;
  packages: Record<string, string>;
  upgraders?: string[];
  recommended?: boolean;
  track?: string;
  version?: string;
  banner?: unknown;
  patchReleaseVersion?: string;
  orderKey?: unknown;
  [key: string]: unknown;
}

export interface DirectoryEntryLike {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface FilesBoundary {
  exists(p: string): boolean;
  pathJoin(...parts: string[]): string;
  pathResolve(...parts: string[]): string;
  pathRelative(from: string, to: string): string;
  pathSep: string;
  containsPath(parent: string, child: string): boolean;
  convertToStandardPath(p: string): string;
  convertToOSPath(p: string): string;
  readdirWithTypes(dir: string): DirectoryEntryLike[];
  usesWarehouse(): boolean;
}

export interface WatchSetLike {
  addFile(filePath: string, hash: string): void;
}

export interface WatchBoundary {
  WatchSet: new () => WatchSetLike;
  readAndWatchDirectory(
    watchSet: WatchSetLike,
    options: { absPath: string; include?: RegExp[] }
  ): string[] | null;
}

export interface BuildmessageCaptureResult {
  hasMessages(): boolean;
  hasMessageWithTag(tag: string): boolean;
}

export interface BuildmessageBoundary {
  assertInJob(): void;
  assertInCapture(): void;
  enterJob<T>(
    options: string | { title: string; rootPath?: string },
    fn: () => T
  ): Promise<Awaited<T>>;
  capture(fn: () => Promise<void> | void): Promise<BuildmessageCaptureResult>;
  jobHasMessages(): boolean;
  mergeMessagesIntoCurrentJob(messages: BuildmessageCaptureResult): void;
  error(
    message: string,
    options?: { file?: string; useMyCaller?: boolean; downcase?: boolean }
  ): void;
}

export interface ConsoleBoundary {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  url(value: string): string;
  isDebugEnabled(): boolean;
  printError(err: unknown): void;
}

export interface RemoteCatalogBoundary extends Catalog {
  DEFAULT_TRACK: string;
  offline?: boolean;
  refresh(options?: Record<string, unknown>): Promise<void>;
  getDefaultReleaseVersion(
    track?: string
  ): Promise<{ track: string; version: string } | null>;
  getReleaseVersion(
    track: string,
    version: string
  ): Promise<ReleaseManifest | null>;
}
