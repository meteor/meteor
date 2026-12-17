const mockOfficialGetReleaseVersion = jest.fn();

jest.mock("./catalog/catalog-remote.js", () => ({
  DEFAULT_TRACK: "METEOR",
  official: {
    offline: false,
    refresh: jest.fn(async () => {}),
    getReleaseVersion: (...args: unknown[]) =>
      mockOfficialGetReleaseVersion(...args),
    getDefaultReleaseVersion: jest.fn(async () => null),
  },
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
  assertInJob: jest.fn(),
  assertInCapture: jest.fn(),
  capture: jest.fn(async (fn: () => Promise<void> | void) => {
    await fn();
    return { hasMessages: () => false, hasMessageWithTag: () => false };
  }),
  mergeMessagesIntoCurrentJob: jest.fn(),
  enterJob: jest.fn(async (_title: unknown, fn: () => unknown) => fn()),
  jobHasMessages: () => false,
  error: jest.fn(),
}));

jest.mock("../fs/files", () => ({
  usesWarehouse: () => false,
}));

jest.mock("../isobuild/compiler.js", () => ({
  isIsobuildFeaturePackage: (name: string) => name.startsWith("isobuild:"),
}));

jest.mock("../utils/utils.js", () => ({
  parsePackageAndVersion: (str: string) => {
    const parts = str.split("@");
    return parts.length === 2 ? { package: parts[0], version: parts[1] } : null;
  },
  printPackageList: jest.fn(),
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
      this.testName = null;
      this.metadata = { summary: `mock ${this.name}`, git: null };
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
import { LayeredCatalog } from "./catalog/catalog";
import { NpmCatalog } from "./catalog/catalog-npm";
import {
  CORE_NPM_SCOPE,
  defaultCoreNpmPackageName,
  generateNpmReleaseManifest,
  getAutoActivatedNpmPackages,
  isAutoActivateNpmPackagesEnabled,
  loadReleaseManifestFromNpm,
} from "./npm-release";
import { PackageMap } from "./package-map";
import * as release from "./release";
import {
  createTempWorkspace,
  installHoistedFixture,
  writeNpmMeteorPackage,
} from "./testing/npm-package-fixtures";
import type { Catalog } from "./types";

describe("npm release manifests and core mapping", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    release.resetCurrentForTest();
    mockOfficialGetReleaseVersion.mockReset();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  test("maps core and scoped Meteor package names to npm names", () => {
    expect(CORE_NPM_SCOPE).toBe("@meteorjs");
    expect(defaultCoreNpmPackageName("mongo")).toBe("@meteorjs/pkg-mongo");
    expect(defaultCoreNpmPackageName("accounts-base")).toBe(
      "@meteorjs/pkg-accounts-base"
    );
    expect(defaultCoreNpmPackageName("aldeed:collection2")).toBe(
      "@aldeed/collection2"
    );
  });

  test("generates and loads @meteorjs/release manifest offline via release.load", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const releasePkgDir = path.join(ws.rootDir, "release-pkg");
      fs.mkdirSync(releasePkgDir, { recursive: true });

      const { packageJson } = generateNpmReleaseManifest({
        version: "3.6.3",
        tool: "meteor-tool@3.6.3",
        packages: { mongo: "2.6.3", tracker: "1.3.4" },
        upgraders: ["3.6-upgrader"],
        recommended: true,
      });
      fs.writeFileSync(
        path.join(releasePkgDir, "package.json"),
        JSON.stringify(packageJson, null, 2)
      );

      writeNpmMeteorPackage(appDir, {
        name: "release-app",
        version: "1.0.0",
        dependencies: { "@meteorjs/release": "3.6.3" },
      });
      installHoistedFixture(appDir, "@meteorjs/release", releasePkgDir);

      const loadedFromHelper = loadReleaseManifestFromNpm(appDir, "3.6.3");
      expect(loadedFromHelper?.name).toBe("METEOR@3.6.3");
      expect(loadedFromHelper?.manifest.npmPackages).toEqual({
        mongo: "@meteorjs/pkg-mongo",
        tracker: "@meteorjs/pkg-tracker",
      });

      const rel = await release.load("3.6.3", { projectDir: appDir });
      expect(rel.isProperRelease()).toBe(true);
      expect(rel.getReleaseTrack()).toBe("METEOR");
      expect(rel.getReleaseVersion()).toBe("3.6.3");
      expect(rel.getPackages()).toEqual({ mongo: "2.6.3", tracker: "1.3.4" });
      expect(mockOfficialGetReleaseVersion).not.toHaveBeenCalled();

      process.env.METEOR_DISABLE_ATMOSPHERE = "1";
      await expect(
        release.load("9.9.9", { projectDir: appDir })
      ).rejects.toBeInstanceOf(release.NoSuchReleaseError);
      expect(mockOfficialGetReleaseVersion).not.toHaveBeenCalled();
    } finally {
      ws.cleanup();
    }
  });

  test("auto-activates only top-level npm Meteor packages when opted in", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const topPkg = path.join(ws.rootDir, "top");
      const transitivePkg = path.join(ws.rootDir, "transitive");

      writeNpmMeteorPackage(topPkg, {
        name: "@acme/top",
        version: "1.0.0",
        dependencies: { "@acme/transitive": "1.0.0" },
        meteor: { packageName: "acme:top" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(transitivePkg, {
        name: "@acme/transitive",
        version: "1.0.0",
        meteor: { packageName: "acme:transitive" },
        packageJsContent: "",
      });

      writeNpmMeteorPackage(appDir, {
        name: "auto-app",
        version: "1.0.0",
        dependencies: { "@acme/top": "1.0.0" },
      });
      installHoistedFixture(appDir, "@acme/top", topPkg);
      installHoistedFixture(appDir, "@acme/transitive", transitivePkg);

      const npmCatalog = new NpmCatalog();
      await npmCatalog.initialize({ projectDir: appDir });

      // Disabled by default
      expect(isAutoActivateNpmPackagesEnabled(appDir)).toBe(false);
      expect(getAutoActivatedNpmPackages(appDir, npmCatalog)).toEqual([]);

      // Enabled via env var
      process.env.METEOR_NPM_AUTO_ACTIVATE = "1";
      expect(getAutoActivatedNpmPackages(appDir, npmCatalog)).toEqual([
        "acme:top",
      ]);

      // Enabled via package.json meteor.autoActivateNpmPackages
      delete process.env.METEOR_NPM_AUTO_ACTIVATE;
      fs.writeFileSync(
        path.join(appDir, "package.json"),
        JSON.stringify({
          name: "auto-app",
          version: "1.0.0",
          dependencies: { "@acme/top": "1.0.0" },
          meteor: { autoActivateNpmPackages: true },
        })
      );
      expect(isAutoActivateNpmPackagesEnabled(appDir)).toBe(true);
      expect(getAutoActivatedNpmPackages(appDir, npmCatalog)).toEqual([
        "acme:top",
      ]);
    } finally {
      ws.cleanup();
    }
  });

  test("resolves full core + community packages offline without Atmosphere", async () => {
    const ws = createTempWorkspace();
    try {
      process.env.METEOR_DISABLE_ATMOSPHERE = "1";
      const appDir = path.join(ws.rootDir, "app");
      const releaseDir = path.join(ws.rootDir, "rel");
      const mongoDir = path.join(ws.rootDir, "mongo");
      const widgetDir = path.join(ws.rootDir, "widget");

      fs.mkdirSync(releaseDir, { recursive: true });
      const { packageJson: relPkgJson } = generateNpmReleaseManifest({
        version: "3.6.3",
        tool: "meteor-tool@3.6.3",
        packages: { mongo: "2.6.3" },
      });
      fs.writeFileSync(
        path.join(releaseDir, "package.json"),
        JSON.stringify(relPkgJson, null, 2)
      );

      writeNpmMeteorPackage(mongoDir, {
        name: "@meteorjs/pkg-mongo",
        version: "2.6.3",
        meteor: { packageName: "mongo", format: "source" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(widgetDir, {
        name: "@acme/widget",
        version: "1.0.0",
        meteor: { packageName: "acme:widget", format: "source" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(appDir, {
        name: "offline-app",
        version: "1.0.0",
        dependencies: {
          "@meteorjs/release": "3.6.3",
          "@meteorjs/pkg-mongo": "2.6.3",
          "@acme/widget": "1.0.0",
        },
        meteor: { packageName: "app:root" },
      });
      fs.writeFileSync(
        path.join(appDir, "package.json"),
        JSON.stringify({
          name: "offline-app",
          version: "1.0.0",
          dependencies: {
            "@meteorjs/release": "3.6.3",
            "@meteorjs/pkg-mongo": "2.6.3",
            "@acme/widget": "1.0.0",
          },
          meteor: { autoActivateNpmPackages: true },
        })
      );

      installHoistedFixture(appDir, "@meteorjs/release", releaseDir);
      installHoistedFixture(appDir, "@meteorjs/pkg-mongo", mongoDir);
      installHoistedFixture(appDir, "@acme/widget", widgetDir);

      const rel = await release.load("METEOR@3.6.3", { projectDir: appDir });
      const npmCatalog = new NpmCatalog();
      await npmCatalog.initialize({ projectDir: appDir });

      const emptyLocal: Catalog = {
        getAllPackageNames: () => [],
        getPackage: () => null,
        getSortedVersions: () => [],
        getSortedVersionRecords: () => [],
        getVersion: () => null,
        getLatestVersion: () => null,
      };
      const projectCatalog = new LayeredCatalog([emptyLocal, npmCatalog]);
      const autoActivated = getAutoActivatedNpmPackages(appDir, npmCatalog);

      expect(autoActivated.sort()).toEqual(["acme:widget", "mongo"]);
      expect(await projectCatalog.getSortedVersions("mongo")).toEqual([
        "2.6.3",
      ]);

      const packageMap = new PackageMap(
        { ...rel.getPackages(), "acme:widget": "1.0.0" },
        { npmCatalog }
      );
      expect(packageMap.getInfo("mongo")?.kind).toBe("npm");
      expect(packageMap.getInfo("acme:widget")?.kind).toBe("npm");
      expect(mockOfficialGetReleaseVersion).not.toHaveBeenCalled();
    } finally {
      ws.cleanup();
    }
  });

  test("ignores dependency names containing traversal segments during release lookup", () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const escapedDir = path.join(ws.rootDir, "evil");
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(escapedDir, { recursive: true });
      fs.writeFileSync(
        path.join(escapedDir, "package.json"),
        JSON.stringify({
          name: "@meteorjs/release",
          version: "9.9.9",
          meteorRelease: {
            track: "METEOR",
            version: "9.9.9",
            tool: "meteor-tool@9.9.9",
            packages: {},
          },
        })
      );
      fs.writeFileSync(
        path.join(appDir, "package.json"),
        JSON.stringify({
          name: "traversal-app",
          version: "1.0.0",
          dependencies: { "../../evil": "1.0.0" },
        })
      );

      expect(loadReleaseManifestFromNpm(appDir, "METEOR@9.9.9")).toBeNull();
    } finally {
      ws.cleanup();
    }
  });
});
