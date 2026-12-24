const path = require("node:path");
const fs = require("fs-extra");

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_INTERVAL_MS = 1_000;
const MANIFEST_PATH = "/__cordova/manifest.json";
const SERVER_VERSION_PATH = "/__native-smoke/version";
const UPDATED_SERVER_VERSION = "Native server version updated";

const FIXTURE_REPLACEMENTS = [
  {
    file: path.join("server", "main.js"),
    from: "Native server version initial",
    to: UPDATED_SERVER_VERSION,
  },
  {
    file: path.join("client", "main.html"),
    from: "Welcome to Meteor Cordova Tests",
    to: "Welcome to Meteor Cordova Tests Updated",
  },
  {
    file: path.join("client", "main.js"),
    from: "Native client version initial",
    to: "Native client version updated",
  },
];

async function applyCordovaFixtureUpdate(appDir) {
  const prepared = [];
  for (const replacement of FIXTURE_REPLACEMENTS) {
    const filePath = path.join(appDir, replacement.file);
    const content = await fs.readFile(filePath, "utf8");
    if (!content.includes(replacement.from)) {
      throw new Error(
        `Required fixture marker "${replacement.from}" not found in ${filePath}`
      );
    }
    prepared.push({
      filePath,
      nextContent: content.replace(replacement.from, replacement.to),
    });
  }

  // Write server and client edits concurrently so FSEvents sees one batch.
  await Promise.all(
    prepared.map(({ filePath, nextContent }) =>
      fs.writeFile(filePath, nextContent, "utf8")
    )
  );
}

async function readServerVersion({
  baseUrl,
  fetchImpl = globalThis.fetch,
  signal,
}) {
  const url = new URL(SERVER_VERSION_PATH, baseUrl).toString();
  const response = await fetchImpl(url, {
    headers: { "cache-control": "no-cache" },
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Server version request failed with HTTP ${response.status}`
    );
  }
  const data = await response.json();
  if (typeof data?.serverVersion !== "string" || !data.serverVersion) {
    throw new Error("Server version payload must contain serverVersion");
  }
  return data.serverVersion;
}

async function readCordovaManifest({
  baseUrl,
  fetchImpl = globalThis.fetch,
  signal,
}) {
  const url = new URL(MANIFEST_PATH, baseUrl).toString();
  const response = await fetchImpl(url, {
    headers: { "cache-control": "no-cache" },
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Cordova manifest request failed with HTTP ${response.status}`
    );
  }
  const manifest = await response.json();
  if (
    typeof manifest?.version !== "string" ||
    manifest.version.length === 0
  ) {
    throw new Error("Cordova manifest must contain a non-empty version");
  }
  return { version: manifest.version, manifest };
}

async function waitForCordovaManifestChange({
  baseUrl,
  previousVersion,
  expectedServerVersion = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  intervalMs = DEFAULT_INTERVAL_MS,
  fetchImpl = globalThis.fetch,
}) {
  const manifestUrl = new URL(MANIFEST_PATH, baseUrl).toString();
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    const abortController = new AbortController();
    const timeoutError = new Error("request timed out");
    let requestTimeout;

    try {
      const timeoutPromise = new Promise((_, reject) => {
        requestTimeout = setTimeout(() => {
          reject(timeoutError);
          abortController.abort(timeoutError);
        }, remainingMs);
      });
      const result = await Promise.race([
        (async () => {
          const manifestResult = await readCordovaManifest({
            baseUrl,
            fetchImpl,
            signal: abortController.signal,
          });
          if (manifestResult.version === previousVersion) {
            return { ready: false, reason: `version remains ${previousVersion}` };
          }
          if (expectedServerVersion) {
            const currentServerVersion = await readServerVersion({
              baseUrl,
              fetchImpl,
              signal: abortController.signal,
            });
            if (currentServerVersion !== expectedServerVersion) {
              return {
                ready: false,
                reason: `server version remains ${currentServerVersion}`,
              };
            }
          }
          return { ready: true, manifestResult };
        })(),
        timeoutPromise,
      ]);
      if (result.ready) {
        return result.manifestResult;
      }
      lastError = new Error(result.reason);
    } catch (error) {
      lastError = error;
      if (error === timeoutError) {
        break;
      }
    } finally {
      clearTimeout(requestTimeout);
    }

    const remainingAfterRequestMs = deadline - Date.now();
    if (remainingAfterRequestMs > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(intervalMs, remainingAfterRequestMs))
      );
    }
  }

  const detail = lastError ? `: ${lastError.message}` : "";
  throw new Error(
    `Timed out waiting for Cordova manifest ${manifestUrl} to change from ` +
      `${previousVersion}${detail}`
  );
}

module.exports = {
  SERVER_VERSION_PATH,
  UPDATED_SERVER_VERSION,
  applyCordovaFixtureUpdate,
  readCordovaManifest,
  readServerVersion,
  waitForCordovaManifestChange,
};
