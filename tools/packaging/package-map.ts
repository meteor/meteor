import * as packageVersionParser from "./package-version-parser";
import type {
  ConsoleBoundary,
  NpmPackageDescriptor,
  PackageMapEntry,
  PackageMapJSONEntry,
  PackageSourceLike,
  ReleaseManifest,
} from "./types";

interface LocalCatalogLike {
  getPackageSource(name: string): PackageSourceLike | null;
}

interface NpmCatalogLike {
  getPackageDescriptor(name: string): NpmPackageDescriptor | null;
  getPackageSource(name: string): PackageSourceLike | null;
}

interface UtilsBoundary {
  parsePackageAndVersion(
    str: string
  ): { package: string; version: string } | null;
  printPackageList(
    items: Array<{ name: string; description: string }>
  ): void;
}

const utils = require("../utils/utils.js") as UtilsBoundary;
const { isIsobuildFeaturePackage } = require("../isobuild/compiler.js") as {
  isIsobuildFeaturePackage(packageName: string): boolean;
};

const hasOwn = Object.prototype.hasOwnProperty;

export interface PackageMapOptions {
  localCatalog?: LocalCatalogLike | null;
  npmCatalog?: NpmCatalogLike | null;
}

/**
 * Represents the choices of package versions being used for a project,
 * distinguishing local, npm-sourced, and prebuilt versioned packages.
 */
export class PackageMap {
  private _map: Record<string, PackageMapEntry> = {};
  private _localCatalog: LocalCatalogLike | null;
  private _npmCatalog: NpmCatalogLike | null;

  constructor(
    versions: Record<string, string>,
    options: PackageMapOptions = {}
  ) {
    this._localCatalog = options.localCatalog || null;
    this._npmCatalog = options.npmCatalog || null;

    for (const [packageName, version] of Object.entries(versions)) {
      // If the constraint solver told us that we needed an isobuild feature,
      // that's fine, but it's not a real package.
      if (isIsobuildFeaturePackage(packageName)) {
        continue;
      }

      const packageSource =
        this._localCatalog &&
        this._localCatalog.getPackageSource(packageName);
      if (packageSource) {
        this._map[packageName] = {
          kind: "local",
          version,
          packageSource,
        };
        continue;
      }

      const npmDescriptor =
        this._npmCatalog &&
        this._npmCatalog.getPackageDescriptor(packageName);
      if (npmDescriptor && npmDescriptor.version === version) {
        this._map[packageName] = {
          kind: "npm",
          version,
          npmName: npmDescriptor.npmName,
          format: npmDescriptor.format,
          sourceRoot: npmDescriptor.sourceRoot,
          isopackDirPath: npmDescriptor.isopackDirPath,
          integrity: npmDescriptor.integrity,
          isWorkspaceSymlink: npmDescriptor.isWorkspaceSymlink,
          packageSource: this._npmCatalog!.getPackageSource(packageName),
        };
        continue;
      }

      this._map[packageName] = {
        kind: "versioned",
        version,
        packageSource: null,
      };
    }
  }

  async eachPackage(
    iterator: (packageName: string, info: PackageMapEntry) => unknown
  ): Promise<void> {
    for (const [packageName, info] of Object.entries(this._map)) {
      // Shallow clone preserves legacy isolation semantics for callers.
      const infoClone: PackageMapEntry = { ...info };
      await iterator(packageName, infoClone);
    }
  }

  getInfo(packageName: string): PackageMapEntry | null {
    if (hasOwn.call(this._map, packageName)) {
      return this._map[packageName];
    }
    return null;
  }

  makeSubsetMap(packageNames: string[]): PackageMap {
    const subsetVersions: Record<string, string> = {};
    for (const packageName of packageNames) {
      const info = this.getInfo(packageName);
      if (!info) {
        throw new Error(`not a subset: ${packageName}`);
      }
      subsetVersions[packageName] = info.version;
    }
    return new PackageMap(subsetVersions, {
      localCatalog: this._localCatalog,
      npmCatalog: this._npmCatalog,
    });
  }

  toJSON(): Record<string, PackageMapJSONEntry> {
    const ret: Record<string, PackageMapJSONEntry> = {};
    for (const [packageName, info] of Object.entries(this._map)) {
      if (info.kind === "local") {
        ret[packageName] = {
          kind: "local",
          sourceRoot: info.packageSource.sourceRoot,
        };
      } else if (info.kind === "npm") {
        ret[packageName] = {
          kind: "npm",
          npmName: info.npmName,
          version: info.version,
          sourceRoot: info.sourceRoot,
          integrity: info.integrity,
        };
      } else {
        ret[packageName] = {
          kind: "versioned",
          version: info.version,
        };
      }
    }
    return ret;
  }

  /**
   * Returns a map from package name to version. Prefer using PackageMap when
   * package kind or local source paths matter.
   */
  toVersionMap(): Record<string, string> {
    const ret: Record<string, string> = {};
    for (const [packageName, info] of Object.entries(this._map)) {
      ret[packageName] = info.version;
    }
    return ret;
  }

  /**
   * Given JSON as returned from toJSON, returns true if every package in
   * the JSON has the same mapping as in this map.
   */
  isSupersetOfJSON(mapJSON: Record<string, PackageMapJSONEntry>): boolean {
    return Object.entries(mapJSON).every(([packageName, jsonInfo]) => {
      const thisInfo = this.getInfo(packageName);
      if (!thisInfo || jsonInfo.kind !== thisInfo.kind) {
        return false;
      }
      if (thisInfo.kind === "local" && jsonInfo.kind === "local") {
        return thisInfo.packageSource.sourceRoot === jsonInfo.sourceRoot;
      }
      if (thisInfo.kind === "npm" && jsonInfo.kind === "npm") {
        return (
          thisInfo.npmName === jsonInfo.npmName &&
          thisInfo.version === jsonInfo.version &&
          thisInfo.sourceRoot === jsonInfo.sourceRoot &&
          thisInfo.integrity === jsonInfo.integrity
        );
      }
      if (thisInfo.kind === "versioned" && jsonInfo.kind === "versioned") {
        return thisInfo.version === jsonInfo.version;
      }
      return false;
    });
  }

  /**
   * Returns a PackageMap representing a catalog ReleaseVersion entry (including
   * its tool). All packages in the returned map are versioned, not local.
   */
  static fromReleaseVersion(releaseVersion: ReleaseManifest): PackageMap {
    const toolPackageVersion =
      releaseVersion.tool &&
      utils.parsePackageAndVersion(releaseVersion.tool);
    if (!toolPackageVersion) {
      throw new Error(`bad tool in release: ${releaseVersion.tool}`);
    }
    const toolPackage = toolPackageVersion.package;
    const toolVersion = toolPackageVersion.version;

    const versionMap: Record<string, string> = {
      ...releaseVersion.packages,
    };
    versionMap[toolPackage] = toolVersion;

    return new PackageMap(versionMap);
  }
}

export interface PackageMapDeltaOptions {
  packageMap: PackageMap;
  cachedVersions: Record<string, string>;
  anticipatedPrereleases?: Record<string, Record<string, boolean>>;
  neededToUseUnanticipatedPrereleases?: boolean;
}

export interface PackageChangeInfo {
  oldVersion: string | null;
  newVersion: string | null;
  isBackwardsIncompatible?: boolean;
  isUnanticipatedPrerelease?: boolean;
  deprecated?: boolean;
  deprecatedMessage?: string;
}

/**
 * Represents the change in a PackageMap between two constraint solver runs.
 */
export class PackageMapDelta {
  private _changedPackages: Record<string, PackageChangeInfo> = {};
  public options: PackageMapDeltaOptions;

  constructor(options: PackageMapDeltaOptions) {
    this.options = options;
  }

  async init(): Promise<void> {
    await this.options.packageMap.eachPackage((packageName, info) => {
      const oldVersion = hasOwn.call(this.options.cachedVersions, packageName)
        ? this.options.cachedVersions[packageName]
        : null;
      this._storeAddOrChange(
        packageName,
        info,
        oldVersion,
        this.options.anticipatedPrereleases,
        this.options.neededToUseUnanticipatedPrereleases
      );
    });

    for (const [packageName, oldVersion] of Object.entries(
      this.options.cachedVersions
    )) {
      if (!this.options.packageMap.getInfo(packageName)) {
        this._storeRemove(packageName, oldVersion);
      }
    }
  }

  private _storeAddOrChange(
    packageName: string,
    newInfo: PackageMapEntry,
    oldVersion: string | null,
    anticipatedPrereleases?: Record<string, Record<string, boolean>>,
    neededToUseUnanticipatedPrereleases?: boolean
  ): void {
    if (newInfo.version === oldVersion) {
      return;
    }

    const backwardsIncompatible =
      oldVersion !== null &&
      packageVersionParser.majorVersion(newInfo.version) !==
        packageVersionParser.majorVersion(oldVersion);

    const isPrerelease = /-/.test(newInfo.version);
    const isAnticipatedPrerelease = Boolean(
      anticipatedPrereleases &&
        hasOwn.call(anticipatedPrereleases, packageName) &&
        hasOwn.call(anticipatedPrereleases[packageName], newInfo.version)
    );

    this._changedPackages[packageName] = {
      oldVersion,
      newVersion: newInfo.version,
      isBackwardsIncompatible: backwardsIncompatible,
      isUnanticipatedPrerelease: Boolean(
        neededToUseUnanticipatedPrereleases &&
          isPrerelease &&
          !isAnticipatedPrerelease
      ),
    };
  }

  private _storeRemove(packageName: string, oldVersion: string): void {
    this._changedPackages[packageName] = {
      oldVersion,
      newVersion: null,
    };
  }

  eachChangedPackage(
    iterator: (packageName: string, info: PackageChangeInfo) => void
  ): void {
    for (const [packageName, info] of Object.entries(this._changedPackages)) {
      iterator(packageName, { ...info });
    }
  }

  hasChanges(): boolean {
    return Object.keys(this._changedPackages).length > 0;
  }

  displayOnConsole(options: { title?: string } = {}): void {
    const resolvedOptions = {
      title: "Changes to your project's package version selections:",
      ...options,
    };

    if (!this.hasChanges()) {
      return;
    }

    const displayItems: Array<{ name: string; description: string }> = [];
    let anyBackwardsIncompatible = false;
    let anyUnanticipatedPrerelease = false;

    this.eachChangedPackage((packageName, info) => {
      if (info.newVersion === null) {
        displayItems.push({
          name: packageName,
          description: "removed from your project",
        });
        return;
      }

      let name = packageName;
      if (info.isBackwardsIncompatible) {
        name += "*";
        anyBackwardsIncompatible = true;
      }
      if (info.isUnanticipatedPrerelease) {
        name += "+";
        anyUnanticipatedPrerelease = true;
      }

      let description: string;
      if (info.oldVersion === null) {
        description = `added, version ${info.newVersion}`;
      } else if (
        packageVersionParser.lessThan(info.oldVersion, info.newVersion)
      ) {
        description = `upgraded from ${info.oldVersion} to ${info.newVersion}`;
      } else {
        description = `downgraded from ${info.oldVersion} to ${info.newVersion}`;
      }

      if (info.deprecated) {
        name += " - DEPRECATED";
        if (info.deprecatedMessage) {
          description += ` - ${info.deprecatedMessage}`;
        }
      }

      displayItems.push({ name, description });
    });

    const { Console } = require("../console/console.js") as {
      Console: ConsoleBoundary;
    };

    Console.info();
    Console.info(resolvedOptions.title);
    Console.info();
    utils.printPackageList(displayItems);
    if (anyBackwardsIncompatible) {
      Console.info(
        "\n" +
          "* These packages have been updated to new versions that are not backwards\n" +
          "  compatible."
      );
    }
    if (anyUnanticipatedPrerelease) {
      Console.info(
        "\n" +
          "+ In order to resolve constraints, we had to use experimental versions of these\n" +
          "  packages."
      );
    }
  }
}
