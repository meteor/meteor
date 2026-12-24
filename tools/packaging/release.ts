import * as catalog from "./catalog/catalog";
import * as catalogUtils from "./catalog/catalog-utils";
import { loadReleaseManifestFromNpm } from "./npm-release";
import type { FilesBoundary, ReleaseManifest } from "./types";

const files = require("../fs/files") as FilesBoundary;

export interface ReleaseOptions {
  name: string | null;
  manifest?: ReleaseManifest;
}

/**
 * Represents either a checkout-based Meteor environment (name === null) or a
 * pinned proper release loaded from a manifest.
 */
export class Release {
  public name: string | null;
  private _manifest: ReleaseManifest | null;

  constructor(options: ReleaseOptions) {
    this.name = options.name;

    if (this.name === null) {
      this._manifest = null;
    } else {
      this._manifest = options.manifest || null;
    }
  }

  isProperRelease(): boolean {
    return this.name !== null;
  }

  isCheckout(): boolean {
    return this.name === null;
  }

  isRecommended(): boolean | undefined {
    return this._requireManifest().recommended;
  }

  private _requireManifest(): ReleaseManifest {
    if (!this.isProperRelease() || !this._manifest) {
      throw new Error("not a proper release?");
    }
    return this._manifest;
  }

  getReleaseTrack(): string {
    if (!this.isProperRelease() || this.name === null) {
      throw new Error("not a proper release?");
    }
    return this.name.split("@")[0];
  }

  getReleaseVersion(): string {
    if (!this.isProperRelease() || this.name === null) {
      throw new Error("not a proper release?");
    }
    return this.name.split("@")[1];
  }

  getToolsPackage(): string {
    return this._requireManifest().tool.split("@")[0];
  }

  getToolsVersion(): string {
    return this._requireManifest().tool.split("@")[1];
  }

  getToolsPackageAtVersion(): string {
    return this._requireManifest().tool;
  }

  getCurrentToolsVersion(): string {
    if (current && current.name) {
      return this._requireManifest().tool;
    }
    return "meteor-tool@CHECKOUT";
  }

  getUpgraders(): string[] {
    return this._requireManifest().upgraders || [];
  }

  getPackages(): Record<string, string> {
    return this._requireManifest().packages;
  }

  getCatalogReleaseData(): ReleaseManifest {
    return this._requireManifest();
  }

  getDisplayName(options?: { noPrefix?: boolean }): string {
    return catalogUtils.displayRelease(
      this.getReleaseTrack(),
      this.getReleaseVersion(),
      options
    );
  }
}

export let current: Release | null = null;
export let forced: boolean | null = null;
export let explicit: boolean | null = null;

/**
 * Returns true if `release.current` matches the release required for the project.
 */
export function usingRightReleaseForApp(projectContext: {
  releaseFile: { fullReleaseName: string | null };
}): boolean {
  if (current === null) {
    throw new Error("no release?");
  }

  if (!files.usesWarehouse() || forced) {
    return true;
  }

  return current.name === projectContext.releaseFile.fullReleaseName;
}

/**
 * Return the name of the latest recommended release on `track`.
 */
export async function latestKnown(track?: string): Promise<string | null> {
  if (!files.usesWarehouse()) {
    throw new Error("called from checkout?");
  }
  if (process.env.METEOR_TEST_LATEST_RELEASE) {
    return process.env.METEOR_TEST_LATEST_RELEASE;
  }

  const defaultRelease = await catalog.official.getDefaultReleaseVersion(track);
  if (!defaultRelease) {
    return null;
  }
  return `${defaultRelease.track}@${defaultRelease.version}`;
}

export class NoSuchReleaseError extends Error {
  constructor() {
    super("No such release");
    this.name = "NoSuchReleaseError";
  }
}

/**
 * Load a release and return it as a Release object without setting `release.current`.
 */
export async function load(
  name: string | null | undefined,
  options: { quiet?: boolean; projectDir?: string | null } = {}
): Promise<Release> {
  if (!name) {
    return new Release({ name: null });
  }

  const parts = name.split("@");
  if (parts.length > 2) {
    throw new Error("too many @s in release name");
  }

  const npmRelease = loadReleaseManifestFromNpm(options.projectDir, name);
  if (npmRelease) {
    return new Release({
      name: npmRelease.name,
      manifest: npmRelease.manifest,
    });
  }

  if (!catalog.isAtmosphereEnabled()) {
    throw new NoSuchReleaseError();
  }

  let track: string;
  let version: string;
  let resolvedName = name;
  if (parts.length === 2) {
    track = parts[0];
    version = parts[1];
  } else {
    track = catalog.DEFAULT_TRACK;
    version = parts[0];
    resolvedName = `${track}@${version}`;
  }

  const releaseVersion = await catalog.official.getReleaseVersion(
    track,
    version
  );
  if (releaseVersion === null) {
    throw new NoSuchReleaseError();
  }

  return new Release({
    name: resolvedName,
    manifest: releaseVersion,
  });
}

/**
 * Set the process-wide `release.current`. May only be called once.
 */
export function setCurrent(
  releaseObject: Release,
  isForced?: boolean,
  isExplicit?: boolean
): void {
  if (current) {
    throw new Error("release set twice?");
  }

  current = releaseObject;
  forced = Boolean(isForced);
  explicit = Boolean(isExplicit);
}

/**
 * Reset process-wide release state for unit tests.
 */
export function resetCurrentForTest(): void {
  current = null;
  forced = null;
  explicit = null;
}
