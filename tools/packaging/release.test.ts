let mockUsesWarehouse = false;
const mockGetReleaseVersion = jest.fn();
const mockGetDefaultReleaseVersion = jest.fn();

jest.mock("./catalog/catalog", () => ({
  DEFAULT_TRACK: "METEOR",
  isAtmosphereEnabled: () => true,
  official: {
    getReleaseVersion: (...args: unknown[]) => mockGetReleaseVersion(...args),
    getDefaultReleaseVersion: (...args: unknown[]) =>
      mockGetDefaultReleaseVersion(...args),
  },
}));

jest.mock("./catalog/catalog-utils", () => ({
  displayRelease: (track: string, version: string) =>
    track === "METEOR" ? `Meteor ${version}` : `${track}@${version}`,
}));

jest.mock("../fs/files", () => ({
  usesWarehouse: () => mockUsesWarehouse,
}));

import * as release from "./release";

describe("Release and release module state", () => {
  beforeEach(() => {
    release.resetCurrentForTest();
    mockUsesWarehouse = false;
    mockGetReleaseVersion.mockReset();
    mockGetDefaultReleaseVersion.mockReset();
  });

  test("checkout release reports checkout status and rejects proper-release accessors", () => {
    const checkout = new release.Release({ name: null });
    expect(checkout.isCheckout()).toBe(true);
    expect(checkout.isProperRelease()).toBe(false);
    expect(checkout.getCurrentToolsVersion()).toBe("meteor-tool@CHECKOUT");
    expect(() => checkout.getReleaseTrack()).toThrow("not a proper release?");
    expect(() => checkout.getPackages()).toThrow("not a proper release?");
  });

  test("proper release exposes track, version, tools, upgraders, and display name", () => {
    const rel = new release.Release({
      name: "METEOR@3.6.3",
      manifest: {
        tool: "meteor-tool@3.6.3",
        packages: { meteor: "2.1.0" },
        upgraders: ["u1"],
        recommended: true,
      },
    });

    expect(rel.isProperRelease()).toBe(true);
    expect(rel.isCheckout()).toBe(false);
    expect(rel.isRecommended()).toBe(true);
    expect(rel.getReleaseTrack()).toBe("METEOR");
    expect(rel.getReleaseVersion()).toBe("3.6.3");
    expect(rel.getToolsPackage()).toBe("meteor-tool");
    expect(rel.getToolsVersion()).toBe("3.6.3");
    expect(rel.getToolsPackageAtVersion()).toBe("meteor-tool@3.6.3");
    expect(rel.getUpgraders()).toEqual(["u1"]);
    expect(rel.getPackages()).toEqual({ meteor: "2.1.0" });
    expect(rel.getDisplayName()).toBe("Meteor 3.6.3");
  });

  test("load handles null, default track, explicit track, invalid '@', and missing releases", async () => {
    const checkout = await release.load(null);
    expect(checkout.isCheckout()).toBe(true);

    const manifest = {
      tool: "meteor-tool@3.6.3",
      packages: { meteor: "2.1.0" },
    };
    mockGetReleaseVersion.mockResolvedValueOnce(manifest);
    const loadedDefault = await release.load("3.6.3");
    expect(mockGetReleaseVersion).toHaveBeenCalledWith("METEOR", "3.6.3");
    expect(loadedDefault.name).toBe("METEOR@3.6.3");

    mockGetReleaseVersion.mockResolvedValueOnce(manifest);
    const loadedCustom = await release.load("CUSTOM@1.0.0");
    expect(mockGetReleaseVersion).toHaveBeenCalledWith("CUSTOM", "1.0.0");
    expect(loadedCustom.name).toBe("CUSTOM@1.0.0");

    mockGetReleaseVersion.mockResolvedValueOnce(null);
    await expect(release.load("9.9.9")).rejects.toBeInstanceOf(
      release.NoSuchReleaseError
    );

    await expect(release.load("a@b@c")).rejects.toThrow(
      "too many @s in release name"
    );
  });

  test("setCurrent enforces single initialization and usingRightReleaseForApp checks warehouse/forced", () => {
    const rel = new release.Release({
      name: "METEOR@3.6.3",
      manifest: { tool: "meteor-tool@3.6.3", packages: {} },
    });

    release.setCurrent(rel, false, true);
    expect(release.current).toBe(rel);
    expect(release.forced).toBe(false);
    expect(release.explicit).toBe(true);
    expect(rel.getCurrentToolsVersion()).toBe("meteor-tool@3.6.3");
    expect(() => release.setCurrent(rel)).toThrow("release set twice?");

    // In checkout (usesWarehouse === false), always returns true
    expect(
      release.usingRightReleaseForApp({
        releaseFile: { fullReleaseName: "METEOR@3.5.0" },
      })
    ).toBe(true);

    // With warehouse enabled, compares release names unless forced
    mockUsesWarehouse = true;
    expect(
      release.usingRightReleaseForApp({
        releaseFile: { fullReleaseName: "METEOR@3.5.0" },
      })
    ).toBe(false);
    expect(
      release.usingRightReleaseForApp({
        releaseFile: { fullReleaseName: "METEOR@3.6.3" },
      })
    ).toBe(true);
  });
});
