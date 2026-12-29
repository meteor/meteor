import * as packageVersionParser from "../package-version-parser";
import type {
  BuildmessageBoundary,
  Catalog,
  ConsoleBoundary,
  MaybePromise,
  PackageRecord,
  RemoteCatalogBoundary,
  VersionRecord,
} from "../types";

const remoteCatalog = require("./catalog-remote.js") as {
  DEFAULT_TRACK: string;
  official: RemoteCatalogBoundary;
};
const { Console } = require("../../console/console.js") as {
  Console: ConsoleBoundary;
};
const buildmessage =
  require("../../utils/buildmessage.js") as BuildmessageBoundary;

export let refreshFailed: boolean | undefined = undefined;
export let refreshError: unknown = undefined;
export let triedToRefreshRecently = false;

/**
 * Update refreshFailed state from external callers without mutating ESM bindings directly.
 */
export function setRefreshFailed(value: boolean | undefined): void {
  refreshFailed = value;
}

/**
 * Update triedToRefreshRecently state from external callers without mutating ESM bindings directly.
 */
export function setTriedToRefreshRecently(value: boolean): void {
  triedToRefreshRecently = value;
}

export interface RefreshStrategyOptions {
  ignoreErrors?: boolean;
  [key: string]: unknown;
}

class RefreshOnceAtStart {
  public options: RefreshStrategyOptions;

  constructor(options: RefreshStrategyOptions = {}) {
    this.options = { ...options };
  }

  async beforeCommand(): Promise<void> {
    if (!(await refreshOrWarn(this.options))) {
      if (this.options.ignoreErrors) {
        Console.debug("Failed to update package catalog, but will continue.");
      } else {
        Console.printError(refreshError);
        Console.error(
          "This command requires an up-to-date package catalog.  Exiting."
        );
        // Avoid circular dependency.
        const { ExitWithCode } = require("../../cli/main.js") as {
          ExitWithCode: new (code: number) => Error;
        };
        throw new ExitWithCode(1);
      }
    }
  }
}

class RefreshNever {
  public options: RefreshStrategyOptions;

  constructor(options: RefreshStrategyOptions = {}) {
    this.options = { ...options };
  }
}

export const Refresh = {
  OnceAtStart: RefreshOnceAtStart,
  Never: RefreshNever,
};

/**
 * Determine whether Atmosphere remote catalog queries are permitted.
 */
export function isAtmosphereEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (
    env.METEOR_DISABLE_ATMOSPHERE === "1" ||
    env.METEOR_DISABLE_ATMOSPHERE === "true"
  ) {
    return false;
  }
  if (env.METEOR_ATMOSPHERE_MODE === "legacy-opt-in") {
    return (
      env.METEOR_ALLOW_ATMOSPHERE === "1" ||
      env.METEOR_ALLOW_ATMOSPHERE === "true"
    );
  }
  return true;
}

/**
 * Return an offline zero-network catalog implementing the Catalog contract.
 */
export function createNullRemoteCatalog(): Catalog {
  return {
    getAllPackageNames: () => [],
    getPackage: () => null,
    getSortedVersions: () => [],
    getSortedVersionRecords: () => [],
    getVersion: () => null,
    getLatestVersion: () => null,
  };
}

/**
 * Refreshes the catalog. Returns true on success, or warns and returns false on
 * network/DDP connection errors. Skips network access when Atmosphere is disabled.
 */
export async function refreshOrWarn(
  options?: RefreshStrategyOptions
): Promise<boolean> {
  if (!isAtmosphereEnabled()) {
    refreshFailed = false;
    return true;
  }
  triedToRefreshRecently = true;
  try {
    await official.refresh(options);
    refreshFailed = false;
    return true;
  } catch (err: unknown) {
    if (
      typeof err !== "object" ||
      err === null ||
      (err as { errorType?: string }).errorType !== "DDP.ConnectionError"
    ) {
      throw err;
    }

    Console.warn("Unable to update package catalog (are you offline?)");
    Console.warn();
    Console.warn(
      "If you are using Meteor behind a proxy, set HTTP_PROXY and HTTPS_PROXY environment variables or see this page for more details: ",
      Console.url(
        "https://github.com/meteor/meteor/wiki/Using-Meteor-behind-a-proxy"
      )
    );

    if (Console.isDebugEnabled()) {
      Console.printError(err);
    }

    Console.warn();

    refreshFailed = true;
    refreshError = err;
    return false;
  }
}

/**
 * Runs `attempt`; if it fails in a way that can be fixed by refreshing the
 * official catalog, refreshes once and retries.
 */
export async function runAndRetryWithRefreshIfHelpful(
  attempt: (canRetry: boolean) => Promise<void> | void
): Promise<void> {
  buildmessage.assertInJob();

  const canRetry =
    isAtmosphereEnabled() && !(triedToRefreshRecently || official.offline);

  const messages = await buildmessage.capture(async () => {
    await attempt(canRetry);
  });

  if (!messages.hasMessages()) {
    return;
  }

  if (!(messages.hasMessageWithTag("refreshCouldHelp") && canRetry)) {
    buildmessage.mergeMessagesIntoCurrentJob(messages);
    return;
  }

  triedToRefreshRecently = true;
  try {
    await official.refresh();
    refreshFailed = false;
  } catch (err: unknown) {
    if (
      typeof err !== "object" ||
      err === null ||
      (err as { errorType?: string }).errorType !== "DDP.ConnectionError"
    ) {
      throw err;
    }
    buildmessage.mergeMessagesIntoCurrentJob(messages);
    await buildmessage.enterJob(
      "refreshing package catalog to resolve previous errors",
      () => {
        const message =
          err instanceof Error ? err.message : String(err);
        buildmessage.error(message);
      }
    );
    return;
  }

  await attempt(false);
}

function isPromise<T>(value: MaybePromise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<T>).then === "function"
  );
}

function acceptNonEmpty(result: unknown): boolean {
  if (result === null || result === undefined) {
    return false;
  }
  if (Array.isArray(result) && result.length === 0) {
    return false;
  }
  return true;
}

function compareVersions(a: string, b: string): number {
  try {
    return packageVersionParser.compare(a, b);
  } catch {
    return a.localeCompare(b);
  }
}

function resolveMaybePromise<T, R>(
  value: MaybePromise<T>,
  fn: (resolved: T) => MaybePromise<R>
): MaybePromise<R> {
  return isPromise(value) ? value.then(fn) : fn(value);
}

function resolveMaybePromiseList<T, R>(
  values: Array<MaybePromise<T>>,
  fn: (resolved: T[]) => R
): MaybePromise<R> {
  return values.some(isPromise)
    ? Promise.all(values).then(fn)
    : fn(values as T[]);
}

/**
 * Queries an ordered stack of catalogs uniformly. Supports both the legacy
 * 2-argument `(localCatalog, otherCatalog)` form and an ordered array of layers.
 */
export class LayeredCatalog implements Catalog {
  public catalogs: Catalog[];
  public localCatalog: Catalog;
  public otherCatalog: Catalog;

  constructor(catalogsOrLocal: Catalog | Catalog[], otherCatalog?: Catalog) {
    if (Array.isArray(catalogsOrLocal)) {
      if (catalogsOrLocal.length === 0) {
        throw new Error("LayeredCatalog requires at least one catalog");
      }
      this.catalogs = [...catalogsOrLocal];
    } else {
      if (!otherCatalog) {
        throw new Error("LayeredCatalog requires otherCatalog");
      }
      this.catalogs = [catalogsOrLocal, otherCatalog];
    }
    this.localCatalog = this.catalogs[0];
    this.otherCatalog = this.catalogs[this.catalogs.length - 1];
  }

  toString(): string {
    return "LayeredCatalog []";
  }

  getLatestVersion(name: string): MaybePromise<VersionRecord | null> {
    return this._returnFirst("getLatestVersion", [name], acceptNonEmpty);
  }

  getAllPackageNames(options?: Record<string, unknown>): MaybePromise<string[]> {
    const results = this.catalogs.map((layer) =>
      layer.getAllPackageNames(options)
    );
    if (results.some(isPromise)) {
      return Promise.all(results).then((resolved) =>
        Array.from(new Set(resolved.flat()))
      );
    }
    return Array.from(new Set((results as string[][]).flat()));
  }

  private _returnFirst<T>(
    method:
      | "getLatestVersion"
      | "getPackage"
      | "getSortedVersions"
      | "getSortedVersionRecords",
    args: unknown[],
    validityOracle: (result: unknown) => boolean
  ): MaybePromise<T> {
    const iterate = (index: number): MaybePromise<T> => {
      const layer = this.catalogs[index];
      const fn = layer[method] as (...fnArgs: unknown[]) => MaybePromise<T>;
      const result = fn.apply(layer, args);
      if (isPromise(result)) {
        return result.then((resolved) => {
          if (validityOracle(resolved) || index === this.catalogs.length - 1) {
            return resolved;
          }
          return iterate(index + 1);
        });
      }
      if (validityOracle(result) || index === this.catalogs.length - 1) {
        return result;
      }
      return iterate(index + 1);
    };

    return iterate(0);
  }

  getPackage(
    name: string,
    options?: Record<string, unknown>
  ): MaybePromise<PackageRecord | null> {
    return this._returnFirst(
      "getPackage",
      options === undefined ? [name] : [name, options],
      acceptNonEmpty
    );
  }

  getSortedVersions(name: string): MaybePromise<string[]> {
    return this._mergeAfterLocal(
      "getSortedVersions",
      name,
      (lists) => Array.from(new Set(lists.flat())).sort(compareVersions)
    );
  }

  getSortedVersionRecords(name: string): MaybePromise<VersionRecord[]> {
    return this._mergeAfterLocal("getSortedVersionRecords", name, (lists) => {
      const byVersion = new Map<string, VersionRecord>();
      for (const records of lists) {
        for (const record of records) {
          // Prefer earlier layers on exact version ties.
          if (!byVersion.has(record.version)) {
            byVersion.set(record.version, record);
          }
        }
      }
      return Array.from(byVersion.values()).sort((a, b) =>
        compareVersions(a.version, b.version)
      );
    });
  }

  private _mergeAfterLocal<Item>(
    method: "getSortedVersions" | "getSortedVersionRecords",
    name: string,
    merge: (lists: Item[][]) => Item[]
  ): MaybePromise<Item[]> {
    const queryLayer = (layer: Catalog): MaybePromise<Item[]> => {
      const fn = layer[method] as (pkgName: string) => MaybePromise<Item[]>;
      return fn.call(layer, name);
    };

    if (this.catalogs.length === 1) {
      return queryLayer(this.catalogs[0]);
    }

    return resolveMaybePromise(queryLayer(this.catalogs[0]), (localItems) => {
      // LocalCatalog strictly shadows lower layers when present.
      if (acceptNonEmpty(localItems)) {
        return localItems;
      }
      if (this.catalogs.length === 2) {
        return queryLayer(this.catalogs[1]);
      }
      return resolveMaybePromiseList(
        this.catalogs.slice(1).map(queryLayer),
        merge
      );
    });
  }

  async getVersion(name: string, version: string): Promise<VersionRecord | null> {
    const hasBuildId = /\+/.test(version);
    for (let i = 0; i < this.catalogs.length; i++) {
      // Build-ID versions (containing '+') exist only in local/source catalogs,
      // not in the final remote Atmosphere layer.
      if (i === this.catalogs.length - 1 && i > 0 && hasBuildId) {
        return null;
      }
      const result = await this.catalogs[i].getVersion(name, version);
      if (result) {
        return result;
      }
    }
    return null;
  }

  /**
   * Returns info on the latest non-prerelease version of a package, or null.
   */
  async getLatestMainlineVersion(name: string): Promise<VersionRecord | null> {
    const versions = [...(await this.getSortedVersions(name))];
    versions.reverse();
    const latest = versions.find((version) => !/-/.test(version));
    if (!latest) {
      return null;
    }
    return await this.getVersion(name, latest);
  }
}

export const DEFAULT_TRACK: string = remoteCatalog.DEFAULT_TRACK;
export const official: RemoteCatalogBoundary = remoteCatalog.official;
