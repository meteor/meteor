import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import {
  createTempWorkspace,
  packFixtureToTarball,
  startMockNpmRegistry,
  writeNpmMeteorPackage,
} from "./npm-package-fixtures";

function httpGet(url: string): Promise<{ statusCode: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode || 0,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on("error", reject);
  });
}

describe("offline npm fixture packing and mock HTTP registry", () => {
  test("packs a Meteor package to .tgz and serves packument + tarball on 127.0.0.1", async () => {
    const ws = createTempWorkspace();
    let registry: Awaited<ReturnType<typeof startMockNpmRegistry>> | null = null;
    try {
      const pkgDir = path.join(ws.rootDir, "pkg");
      const tarDir = path.join(ws.rootDir, "tarballs");
      writeNpmMeteorPackage(pkgDir, {
        name: "@test-scope/demo-pkg",
        version: "1.4.0",
        meteor: {
          packageName: "test-scope:demo-pkg",
          format: "source",
        },
        packageJsContent:
          "Package.describe({ summary: 'demo', version: '1.4.0' });\n",
      });

      const tarballPath = packFixtureToTarball(pkgDir, tarDir);
      expect(fs.existsSync(tarballPath)).toBe(true);

      registry = await startMockNpmRegistry([
        {
          name: "@test-scope/demo-pkg",
          version: "1.4.0",
          tarballPath,
          meteor: { packageName: "test-scope:demo-pkg", format: "source" },
        },
      ]);

      const metaResp = await httpGet(
        `${registry.url}/${encodeURIComponent("@test-scope/demo-pkg")}`
      );
      expect(metaResp.statusCode).toBe(200);

      const packument = JSON.parse(metaResp.body.toString("utf8")) as {
        name: string;
        "dist-tags": Record<string, string>;
        versions: Record<
          string,
          { dist: { tarball: string; shasum: string; integrity: string } }
        >;
      };
      expect(packument.name).toBe("@test-scope/demo-pkg");
      expect(packument["dist-tags"].latest).toBe("1.4.0");

      const dist = packument.versions["1.4.0"].dist;
      const tgzResp = await httpGet(dist.tarball);
      expect(tgzResp.statusCode).toBe(200);

      const actualSha1 = crypto
        .createHash("sha1")
        .update(tgzResp.body)
        .digest("hex");
      expect(actualSha1).toBe(dist.shasum);
    } finally {
      if (registry) {
        await registry.close();
      }
      ws.cleanup();
    }
  });
});
