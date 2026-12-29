import { execFileSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import type { NpmMeteorManifest } from "../types";

export interface TempWorkspace {
  rootDir: string;
  cleanup: () => void;
}

export interface WriteNpmMeteorPackageOptions {
  name: string;
  version: string;
  meteor?: NpmMeteorManifest;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  packageJsContent?: string;
  isopackJson?: Record<string, unknown>;
  unibuilds?: Record<string, Record<string, unknown>>;
  extraFiles?: Record<string, string>;
}

export interface MockRegistryPackageSpec {
  name: string;
  version: string;
  tarballPath: string;
  dependencies?: Record<string, string>;
  meteor?: NpmMeteorManifest;
  distTag?: string;
}

export interface MockNpmRegistryHandle {
  url: string;
  close: () => Promise<void>;
}

/**
 * Create a disposable temporary workspace with a cleanup helper.
 */
export function createTempWorkspace(
  prefix = "meteor-npm-pkg-"
): TempWorkspace {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    rootDir,
    cleanup: () => {
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

/**
 * Write an npm package fixture (optionally containing `"meteor"` metadata,
 * `package.js`, or prebuilt `isopack/isopack.json`) into `dir`.
 */
export function writeNpmMeteorPackage(
  dir: string,
  options: WriteNpmMeteorPackageOptions
): void {
  fs.mkdirSync(dir, { recursive: true });

  const pkgJson: Record<string, unknown> = {
    name: options.name,
    version: options.version,
  };
  if (options.dependencies) {
    pkgJson.dependencies = options.dependencies;
  }
  if (options.devDependencies) {
    pkgJson.devDependencies = options.devDependencies;
  }
  if (options.optionalDependencies) {
    pkgJson.optionalDependencies = options.optionalDependencies;
  }
  if (options.meteor) {
    pkgJson.meteor = options.meteor;
  }
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify(pkgJson, null, 2),
    "utf8"
  );

  if (options.packageJsContent !== undefined) {
    const relPackageJs =
      options.meteor?.packageJs?.replace(/^\.\//, "") || "package.js";
    const targetPath = path.join(dir, relPackageJs);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, options.packageJsContent, "utf8");
  }

  if (options.isopackJson) {
    const relIsopackDir =
      options.meteor?.isopackDir?.replace(/^\.\//, "") || "isopack";
    const isopackDir = path.join(dir, relIsopackDir);
    fs.mkdirSync(isopackDir, { recursive: true });
    fs.writeFileSync(
      path.join(isopackDir, "isopack.json"),
      JSON.stringify(options.isopackJson, null, 2),
      "utf8"
    );

    if (options.unibuilds) {
      for (const [relPath, json] of Object.entries(options.unibuilds)) {
        const unibuildPath = path.join(isopackDir, relPath);
        fs.mkdirSync(path.dirname(unibuildPath), { recursive: true });
        fs.writeFileSync(unibuildPath, JSON.stringify(json, null, 2), "utf8");
      }
    }
  }

  if (options.extraFiles) {
    for (const [relPath, content] of Object.entries(options.extraFiles)) {
      const targetPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, content, "utf8");
    }
  }
}

function nodeModulesTarget(nodeModulesDir: string, npmName: string): string {
  return path.join(nodeModulesDir, ...npmName.split("/"));
}

/**
 * Install a fixture directory into `appDir/node_modules/<npmName>` using
 * standard hoisted copies (npm / Yarn classic layout).
 */
export function installHoistedFixture(
  appDir: string,
  npmName: string,
  fixtureDir: string
): string {
  const targetDir = nodeModulesTarget(path.join(appDir, "node_modules"), npmName);
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(fixtureDir, targetDir, { recursive: true });
  return targetDir;
}

/**
 * Install a fixture into a pnpm-style `.pnpm` virtual store and symlink from
 * `appDir/node_modules/<npmName>` into the store path.
 */
export function installPnpmStyleFixture(
  appDir: string,
  npmName: string,
  version: string,
  fixtureDir: string
): string {
  const storeKey = `${npmName.replace(/\//g, "+")}@${version}`;
  const storePkgDir = nodeModulesTarget(
    path.join(appDir, "node_modules", ".pnpm", storeKey, "node_modules"),
    npmName
  );
  fs.mkdirSync(path.dirname(storePkgDir), { recursive: true });
  fs.cpSync(fixtureDir, storePkgDir, { recursive: true });

  const linkPath = nodeModulesTarget(path.join(appDir, "node_modules"), npmName);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(storePkgDir, linkPath, "dir");
  return linkPath;
}

/**
 * Symlink a workspace package outside `node_modules` into
 * `appDir/node_modules/<npmName>`.
 */
export function installWorkspaceSymlinkFixture(
  appDir: string,
  npmName: string,
  workspacePkgDir: string
): string {
  const linkPath = nodeModulesTarget(path.join(appDir, "node_modules"), npmName);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(path.resolve(workspacePkgDir), linkPath, "dir");
  return linkPath;
}

/**
 * Pack a package directory to a `.tgz` tarball using `npm pack`.
 */
export function packFixtureToTarball(pkgDir: string, outDir: string): string {
  fs.mkdirSync(outDir, { recursive: true });
  const stdout = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", outDir],
    {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 30_000,
    }
  ).trim();
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  const filename = lines[lines.length - 1];
  return path.join(outDir, filename);
}

/**
 * Start a local in-process mock npm HTTP registry bound to 127.0.0.1 on an
 * ephemeral port for offline registry simulation.
 */
export async function startMockNpmRegistry(
  packages: MockRegistryPackageSpec[]
): Promise<MockNpmRegistryHandle> {
  const packuments = new Map<string, Record<string, unknown>>();
  const tarballs = new Map<string, Buffer>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname.startsWith("/tarballs/")) {
      const tarballBytes = tarballs.get(pathname);
      if (!tarballBytes) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(tarballBytes.length));
      res.end(tarballBytes);
      return;
    }

    const decodedName = decodeURIComponent(pathname.slice(1));
    const packument = packuments.get(decodedName);
    if (!packument) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(packument));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Mock npm registry failed to bind to an ephemeral TCP port");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  for (const spec of packages) {
    const bytes = fs.readFileSync(spec.tarballPath);
    const shasum = crypto.createHash("sha1").update(bytes).digest("hex");
    const integrity = `sha512-${crypto
      .createHash("sha512")
      .update(bytes)
      .digest("base64")}`;
    const tarballKey = `/tarballs/${encodeURIComponent(
      `${spec.name}-${spec.version}.tgz`
    )}`;
    tarballs.set(tarballKey, bytes);

    const existing = packuments.get(spec.name) || {
      name: spec.name,
      "dist-tags": {},
      versions: {},
    };
    const versions = existing.versions as Record<string, unknown>;
    const distTags = existing["dist-tags"] as Record<string, string>;

    versions[spec.version] = {
      name: spec.name,
      version: spec.version,
      dependencies: spec.dependencies || {},
      ...(spec.meteor ? { meteor: spec.meteor } : {}),
      dist: {
        tarball: `${baseUrl}${tarballKey}`,
        shasum,
        integrity,
      },
    };
    distTags[spec.distTag || "latest"] = spec.version;
    packuments.set(spec.name, existing);
  }

  return {
    url: baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
