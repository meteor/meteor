import type { ConsoleBoundary } from "../types";

interface CatalogModuleRef {
  DEFAULT_TRACK: string;
  official: { offline?: boolean };
  refreshFailed?: boolean;
}

/**
 * Split a release specifier into [track, version], defaulting track to DEFAULT_TRACK.
 */
export function splitReleaseName(releaseName: string): [string, string] {
  const parts = releaseName.split("@");
  if (parts.length === 1) {
    const catalog = require("./catalog") as CatalogModuleRef;
    return [catalog.DEFAULT_TRACK, parts[0]];
  }

  const track = parts[0];
  // Do we forbid '@' sign in release versions? I sure hope so, but let's
  // be careful.
  const version = parts.slice(1).join("@");
  return [track, version];
}

/**
 * Format a release track and version for user-facing output.
 */
export function displayRelease(
  track: string,
  version: string,
  options: { noPrefix?: boolean } = {}
): string {
  const catalog = require("./catalog") as CatalogModuleRef;
  const prefix = options.noPrefix ? "" : "Meteor ";

  if (track === catalog.DEFAULT_TRACK) {
    return prefix + version;
  }
  return `${track}@${version}`;
}

/**
 * If we have failed to update the catalog, informs the user and advises them to
 * go online for up to date information.
 */
export function explainIfRefreshFailed(): void {
  const { Console } = require("../../console/console.js") as {
    Console: ConsoleBoundary;
  };
  const catalog = require("./catalog") as CatalogModuleRef;
  if (catalog.official.offline || catalog.refreshFailed) {
    Console.info(
      "Your package catalog may be out of date.\n" +
        "Please connect to the internet and try again."
    );
  }
}
