jest.mock("./catalog/catalog-remote.js", () => ({
  DEFAULT_TRACK: "METEOR",
  official: {},
}));

jest.mock("../console/console.js", () => ({
  Console: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    url: (value: string) => value,
    isDebugEnabled: () => false,
    printError: jest.fn(),
  },
}));

jest.mock("../utils/buildmessage.js", () => ({
  assertInCapture: jest.fn(),
  enterJob: jest.fn(async (_opts: unknown, fn: () => unknown) => fn()),
  jobHasMessages: () => false,
  error: jest.fn(),
}));

jest.mock("../isobuild/package-source.js", () => {
  const fs = require("fs");
  const path = require("path");
  return class MockPackageSource {
    public name = "";
    public version = "";
    public sourceRoot = "";
    public testName: string | null = null;
    public isTest = false;
    public debugOnly = false;
    public prodOnly = false;
    public testOnly = false;
    public devOnly = false;
    public deprecated = false;
    public deprecatedMessage: string | null = null;
    public metadata: { summary?: string | null; git?: string | null } = {};

    async initFromPackageDir(
      dir: string,
      options: Record<string, unknown> = {}
    ): Promise<void> {
      this.sourceRoot = dir;
      const pkgJson = JSON.parse(
        fs.readFileSync(path.join(dir, "package.json"), "utf8")
      );
      this.name = String(
        options.name || pkgJson.meteor?.packageName || pkgJson.name
      );
      this.version = String(pkgJson.version || "0.0.0");
      this.isTest = this.name.startsWith("local-test:");
      this.testName = this.isTest ? null : `local-test:${this.name}`;
      this.metadata = { summary: "mock", git: null };
    }

    getDependencyMetadata() {
      return {};
    }

    containsPlugins() {
      return false;
    }
  };
});

import * as fs from "fs";
import * as path from "path";
import { NpmCatalog } from "./catalog/catalog-npm";
import {
  defaultNpmNameForMeteorPackage,
  generateNpmManifestFromPackageSource,
  inferNpmPackageNameFromSpec,
  installNpmMeteorPackage,
  isLocalPackagePathArg,
  isNpmPackageSpecifier,
  resolveTestPackageTarget,
  stripNpmSpecifierPrefix,
  writeNpmManifestForPackage,
} from "./npm-package-cli";
import {
  createTempWorkspace,
  packFixtureToTarball,
  startMockNpmRegistry,
  writeNpmMeteorPackage,
} from "./testing/npm-package-fixtures";

describe("npm specifier and path classification", () => {
  test("classifies npm specifiers vs Atmosphere, Cordova, and local paths", () => {
    expect(isNpmPackageSpecifier("@aldeed/collection2")).toBe(true);
    expect(isNpmPackageSpecifier("@aldeed/collection2@4.1.0")).toBe(true);
    expect(isNpmPackageSpecifier("npm:my-meteor-pkg@^1.0.0")).toBe(true);
    expect(isNpmPackageSpecifier("file:./pkg-1.0.0.tgz")).toBe(true);
    expect(isNpmPackageSpecifier("./dist/my-pkg.tgz")).toBe(true);

    expect(isNpmPackageSpecifier("aldeed:collection2")).toBe(false);
    expect(isNpmPackageSpecifier("aldeed:collection2@4.1.0")).toBe(false);
    expect(isNpmPackageSpecifier("mongo")).toBe(false);
    expect(isNpmPackageSpecifier("cordova:cordova-plugin-camera@6.0.0")).toBe(
      false
    );
    expect(isNpmPackageSpecifier("./packages/local-pkg")).toBe(false);

    expect(stripNpmSpecifierPrefix("npm:@scope/pkg@1.0.0")).toBe(
      "@scope/pkg@1.0.0"
    );
    expect(inferNpmPackageNameFromSpec("npm:@scope/pkg@^1.2.3")).toBe(
      "@scope/pkg"
    );
    expect(inferNpmPackageNameFromSpec("plain-pkg@1.0.0")).toBe("plain-pkg");
    expect(inferNpmPackageNameFromSpec("file:./pkg.tgz")).toBeNull();

    expect(isLocalPackagePathArg("./packages/foo")).toBe(true);
    expect(isLocalPackagePathArg("../foo")).toBe(true);
    expect(isLocalPackagePathArg("packages/foo")).toBe(true);
    expect(isLocalPackagePathArg("@scope/foo")).toBe(false);
    expect(isLocalPackagePathArg("aldeed:collection2")).toBe(false);
  });
});

describe("installNpmMeteorPackage offline flows", () => {
  test("installs from local mock HTTP registry and registers in NpmCatalog", async () => {
    const ws = createTempWorkspace();
    let registry: Awaited<ReturnType<typeof startMockNpmRegistry>> | null = null;
    try {
      const pkgDir = path.join(ws.rootDir, "pkg-src");
      const tarDir = path.join(ws.rootDir, "tarballs");
      const appDir = path.join(ws.rootDir, "app");
      fs.mkdirSync(appDir, { recursive: true });

      writeNpmMeteorPackage(pkgDir, {
        name: "@test-scope/add-demo",
        version: "1.0.0",
        meteor: {
          packageName: "test-scope:add-demo",
          format: "source",
        },
        packageJsContent:
          "Package.describe({ name: 'test-scope:add-demo', version: '1.0.0' });\n",
      });

      const tarballPath = packFixtureToTarball(pkgDir, tarDir);
      registry = await startMockNpmRegistry([
        {
          name: "@test-scope/add-demo",
          version: "1.0.0",
          tarballPath,
          meteor: { packageName: "test-scope:add-demo", format: "source" },
        },
      ]);

      const result = await installNpmMeteorPackage(
        appDir,
        "@test-scope/add-demo@1.0.0",
        { registry: registry.url }
      );
      expect(result).toEqual({
        ok: true,
        npmName: "@test-scope/add-demo",
        packageName: "test-scope:add-demo",
        version: "1.0.0",
        descriptor: expect.objectContaining({
          packageName: "test-scope:add-demo",
          npmName: "@test-scope/add-demo",
          version: "1.0.0",
        }),
      });

      const catalog = new NpmCatalog();
      await catalog.initialize({ projectDir: appDir });
      expect(catalog.getAllNonTestPackageNames()).toEqual([
        "test-scope:add-demo",
      ]);
      expect(
        catalog.getPackageDescriptor("test-scope:add-demo")?.isWorkspaceSymlink
      ).toBe(false);
    } finally {
      if (registry) {
        await registry.close();
      }
      ws.cleanup();
    }
  });

  test("supports pre-publish npm pack file:*.tgz simulation and rejects plain npm packages", async () => {
    const ws = createTempWorkspace();
    let registry: Awaited<ReturnType<typeof startMockNpmRegistry>> | null = null;
    try {
      const validPkgDir = path.join(ws.rootDir, "valid-pkg");
      const plainPkgDir = path.join(ws.rootDir, "plain-pkg");
      const tarDir = path.join(ws.rootDir, "tarballs");
      const appDir = path.join(ws.rootDir, "app");
      fs.mkdirSync(appDir, { recursive: true });

      writeNpmMeteorPackage(validPkgDir, {
        name: "@author/packed-pkg",
        version: "2.1.0",
        meteor: { packageName: "author:packed-pkg", format: "source" },
        packageJsContent:
          "Package.describe({ name: 'author:packed-pkg', version: '2.1.0' });\n",
      });
      const validTgz = packFixtureToTarball(validPkgDir, tarDir);

      const fileInstall = await installNpmMeteorPackage(appDir, `file:${validTgz}`);
      expect(fileInstall.ok).toBe(true);
      if (fileInstall.ok) {
        expect(fileInstall.packageName).toBe("author:packed-pkg");
      }

      writeNpmMeteorPackage(plainPkgDir, {
        name: "@author/not-meteor",
        version: "1.0.0",
      });
      const plainTgz = packFixtureToTarball(plainPkgDir, tarDir);
      registry = await startMockNpmRegistry([
        {
          name: "@author/not-meteor",
          version: "1.0.0",
          tarballPath: plainTgz,
        },
      ]);

      const rejected = await installNpmMeteorPackage(appDir, "@author/not-meteor", {
        registry: registry.url,
      });
      expect(rejected).toEqual({
        ok: false,
        error: expect.stringContaining('does not contain a "meteor" manifest'),
      });
    } finally {
      if (registry) {
        await registry.close();
      }
      ws.cleanup();
    }
  });
});

describe("authoring manifest generator and test-packages target resolution", () => {
  test("generates and writes package.json from PackageSource metadata and Npm.depends", () => {
    const ws = createTempWorkspace();
    try {
      const pkgDir = path.join(ws.rootDir, "my-pkg");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "package.js"), "// package.js\n");
      fs.writeFileSync(
        path.join(pkgDir, "package.json"),
        JSON.stringify({
          license: "MIT",
          scripts: { test: "echo ok" },
          dependencies: { existing: "^1.0.0" },
        })
      );

      expect(defaultNpmNameForMeteorPackage("aldeed:collection2")).toBe(
        "@aldeed/collection2"
      );
      expect(defaultNpmNameForMeteorPackage("mongo")).toBe("mongo");

      const dryResult = writeNpmManifestForPackage(pkgDir, {
        dryRun: true,
        packageSource: {
          name: "aldeed:collection2",
          version: "4.1.0",
          metadata: { summary: "Attach schemas to Mongo collections" },
          npmDependencies: { "simpl-schema": "3.0.0" },
          npmDevDependencies: { "tiny-test-helper": "0.2.0" },
        },
      });

      expect(dryResult.ok).toBe(true);
      if (dryResult.ok) {
        expect(dryResult.wroteFile).toBe(false);
        expect(dryResult.packageJson).toEqual({
          name: "@aldeed/collection2",
          version: "4.1.0",
          description: "Attach schemas to Mongo collections",
          license: "MIT",
          scripts: { test: "echo ok" },
          dependencies: {
            existing: "^1.0.0",
            "simpl-schema": "3.0.0",
          },
          devDependencies: {
            "tiny-test-helper": "0.2.0",
          },
          meteor: {
            packageName: "aldeed:collection2",
            format: "source",
            packageJs: "./package.js",
          },
        });
      }

      const writeResult = writeNpmManifestForPackage(pkgDir, {
        npmName: "@custom-scope/collection2",
        packageSource: {
          name: "aldeed:collection2",
          version: "4.1.0",
          npmDependencies: { "simpl-schema": "3.0.0" },
        },
      });
      expect(writeResult.ok).toBe(true);
      const written = JSON.parse(
        fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")
      ) as { name: string; meteor: { packageName: string } };
      expect(written.name).toBe("@custom-scope/collection2");
      expect(written.meteor.packageName).toBe("aldeed:collection2");

      const invalid = generateNpmManifestFromPackageSource({
        packageDir: pkgDir,
        packageSource: { name: "bad/name", version: "1.0.0" },
      });
      expect(invalid.ok).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  test("resolves meteor test-packages targets across local paths, local names, and NpmCatalog", () => {
    const projectContext = {
      localCatalog: {
        getVersionBySourceRoot: (root: string) =>
          root === "/app/packages/local-a"
            ? {
                packageName: "local:a",
                version: "1.0.0",
                testName: "local-test:local:a",
                dependencies: {},
              }
            : null,
        getLatestVersion: (name: string) =>
          name === "local:a"
            ? {
                packageName: "local:a",
                version: "1.0.0",
                testName: "local-test:local:a",
                dependencies: {},
              }
            : null,
      },
      npmCatalog: {
        getAllDescriptors: () => [
          {
            packageName: "acme:widget",
            npmName: "@acme/widget",
            version: "1.2.0",
            format: "source" as const,
            sourceRoot: "/app/node_modules/@acme/widget",
            packageJsPath: "/app/node_modules/@acme/widget/package.js",
            isopackDirPath: null,
            integrity: "hash",
            isWorkspaceSymlink: false,
          },
        ],
        getLatestVersion: (name: string) =>
          name === "acme:widget"
            ? {
                packageName: "acme:widget",
                version: "1.2.0",
                testName: "local-test:acme:widget",
                dependencies: {},
              }
            : null,
      },
    };

    expect(
      resolveTestPackageTarget(projectContext, "./packages/local-a", {
        pathResolve: () => "/app/packages/local-a",
      })
    ).toEqual({ ok: true, testName: "local-test:local:a" });

    expect(resolveTestPackageTarget(projectContext, "local:a")).toEqual({
      ok: true,
      testName: "local-test:local:a",
    });

    expect(resolveTestPackageTarget(projectContext, "acme:widget")).toEqual({
      ok: true,
      testName: "local-test:acme:widget",
    });

    expect(resolveTestPackageTarget(projectContext, "@acme/widget")).toEqual({
      ok: true,
      testName: "local-test:acme:widget",
    });

    expect(
      resolveTestPackageTarget(projectContext, "@acme/missing", {
        explicit: true,
      })
    ).toEqual({
      ok: false,
      error: expect.stringContaining("cannot test"),
    });

    expect(isLocalPackagePathArg("npm:@acme/widget")).toBe(false);
    expect(resolveTestPackageTarget(projectContext, "npm:@acme/widget")).toEqual({
      ok: true,
      testName: "local-test:acme:widget",
    });

    const wrapResult = generateNpmManifestFromPackageSource({
      packageDir: "/tmp/wrap-pkg",
      packageSource: {
        name: "acme:wrapped",
        version: "1.2.3_1",
      },
    });
    expect(wrapResult.ok).toBe(false);
    if (!wrapResult.ok) {
      expect(wrapResult.error).toContain("valid npm semver");
    }
  });

  test("restores package.json and handles unchanged file specs and workspace symlinks on install", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const localPkgDir = path.join(ws.rootDir, "linked-pkg");
      const invalidPkgDir = path.join(ws.rootDir, "plain-pkg");
      writeNpmMeteorPackage(localPkgDir, {
        name: "@acme/linked",
        version: "1.0.0",
        meteor: { packageName: "acme:linked", format: "source" },
        packageJsContent: "Package.describe({ version: '1.0.0' });",
      });
      writeNpmMeteorPackage(invalidPkgDir, {
        name: "@acme/plain",
        version: "1.0.0",
      });

      fs.mkdirSync(appDir, { recursive: true });
      const initialPkgJson = JSON.stringify(
        {
          name: "my-app",
          version: "1.0.0",
          dependencies: { "@acme/linked": "file:../linked-pkg" },
        },
        null,
        2
      );
      fs.writeFileSync(path.join(appDir, "package.json"), initialPkgJson);
      const installedSymlink = path.join(appDir, "node_modules", "@acme", "linked");
      fs.mkdirSync(path.dirname(installedSymlink), { recursive: true });
      fs.symlinkSync(localPkgDir, installedSymlink);

      const reinstallResult = await installNpmMeteorPackage(
        appDir,
        "file:../linked-pkg",
        {
          runNpm: async () => {
            // Re-adding the same file: spec leaves dependencies unchanged.
          },
        }
      );
      expect(reinstallResult.ok).toBe(true);
      if (reinstallResult.ok) {
        expect(reinstallResult.npmName).toBe("@acme/linked");
        expect(reinstallResult.descriptor.isWorkspaceSymlink).toBe(true);
      }

      const failResult = await installNpmMeteorPackage(appDir, "@acme/plain", {
        runNpm: async (_args, { cwd }) => {
          fs.writeFileSync(
            path.join(cwd, "package.json"),
            JSON.stringify({
              name: "my-app",
              dependencies: {
                "@acme/linked": "file:../linked-pkg",
                "@acme/plain": "1.0.0",
              },
            })
          );
          const plainInstallDir = path.join(cwd, "node_modules", "@acme", "plain");
          fs.mkdirSync(plainInstallDir, { recursive: true });
          fs.copyFileSync(
            path.join(invalidPkgDir, "package.json"),
            path.join(plainInstallDir, "package.json")
          );
        },
      });
      expect(failResult.ok).toBe(false);
      expect(fs.readFileSync(path.join(appDir, "package.json"), "utf8")).toBe(
        initialPkgJson
      );
    } finally {
      ws.cleanup();
    }
  });

  test("emits schemaVersion 1 and validates isopack.json identity for format isopack", () => {
    const ws = createTempWorkspace();
    try {
      const validIsoDir = path.join(ws.rootDir, "valid-iso");
      writeNpmMeteorPackage(validIsoDir, {
        name: "@acme/iso-pkg",
        version: "1.4.0",
        isopackJson: {
          "isopack-2": {
            name: "acme:iso-pkg",
            version: "1.4.0",
            summary: "Prebuilt canonical isopack",
            builds: [],
          },
        },
      });

      const validRes = writeNpmManifestForPackage(validIsoDir, {
        format: "isopack",
        packageSource: {
          name: "acme:iso-pkg",
          version: "1.4.0",
          metadata: { summary: "Prebuilt canonical isopack" },
        },
      });
      expect(validRes.ok).toBe(true);
      if (validRes.ok) {
        expect(validRes.wroteFile).toBe(true);
        expect(validRes.packageJson.meteor).toEqual({
          packageName: "acme:iso-pkg",
          format: "isopack",
          isopackDir: "./isopack",
          schemaVersion: 1,
        });
        expect(validRes.descriptor.schemaVersion).toBe(1);
      }

      const mismatchRes = writeNpmManifestForPackage(validIsoDir, {
        format: "isopack",
        dryRun: true,
        packageSource: {
          name: "acme:iso-pkg",
          version: "1.5.0",
        },
      });
      expect(mismatchRes).toEqual({
        ok: false,
        error: expect.stringContaining("does not match package.json version"),
      });
    } finally {
      ws.cleanup();
    }
  });
});
