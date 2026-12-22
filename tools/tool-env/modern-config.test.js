const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getToolModernConfig } = require("./tool-runtime-cache");
const { resolveModernConfig } = require("./modern-config");

test("single-pass npm reads follow modern defaults and overrides across bootstrap and reload", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-modern-config-"));
  const env = process.env;
  try {
    process.env = { ...env };
    const disabled = { singlePassNpmSources: false };
    fs.mkdirSync(path.join(root, ".meteor"));
    fs.writeFileSync(path.join(root, ".meteor", "packages"), "meteor\n");
    jest.spyOn(process, "cwd").mockReturnValue(root);
    for (const [modern, override, reader, fastPaths] of [
      [undefined, undefined, true, true],
      [true, undefined, true, true],
      [false, undefined, false, false],
      [{ fastWatchPaths: false }, undefined, true, false],
      [disabled, undefined, false, true],
      [disabled, true, true, true],
      [{ singlePassNpmSources: true }, false, false, false],
      [disabled, {}, true, true],
      [true, disabled, false, true],
    ]) {
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ meteor: { modern } }));
      if (override === undefined) delete process.env.METEOR_MODERN;
      else process.env.METEOR_MODERN = JSON.stringify(override);
      const expected = { singlePassNpmSources: reader, fastWatchPaths: fastPaths };
      expect(getToolModernConfig()).toMatchObject(expected);
      expect(resolveModernConfig(modern)).toMatchObject(expected);
    }
  } finally {
    jest.restoreAllMocks();
    process.env = env;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
