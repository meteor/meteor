import assert from "node:assert/strict";
import files from "../fs/files";
import Builder from "../isobuild/builder";
import NpmDiscards from "../isobuild/npm-discards";
import { MeteorConfig } from "../project-context";
import { getMeteorConfig, initMeteorConfig, setMeteorConfig } from "../tool-env/meteor-config";
import { define } from "../tool-testing/selftest";

define("builder - fast dependency copy follows modern defaults and overrides", async () => {
  const saved = getMeteorConfig();
  const override = process.env.METEOR_MODERN;
  const disabled = { fastDependencyCopy: false };
  try {
    for (const [modern, env, expected] of [
      [undefined, undefined, true],
      [true, undefined, true],
      [false, undefined, false],
      [{}, undefined, true],
      [{ watcher: false }, undefined, true],
      [disabled, undefined, false],
      [disabled, true, true],
      [true, false, false],
      [true, disabled, false],
    ]) {
      const appDirectory = files.mkdtemp("copy-config-");
      files.writeFile(files.pathJoin(appDirectory, "package.json"),
        JSON.stringify({ meteor: { modern } }));
      if (env === undefined) delete process.env.METEOR_MODERN;
      else process.env.METEOR_MODERN = JSON.stringify(env);

      const initial = initMeteorConfig(appDirectory).modern;
      assert.equal(initial.fastDependencyCopy, expected,
        JSON.stringify({ modern, env }));
      if (modern === disabled && env === undefined) assert.equal(initial.watcher, true);
      setMeteorConfig(saved);
      new MeteorConfig({ appDirectory }).get("modern");
      assert.deepEqual(getMeteorConfig().modern, initial);
    }
  } finally {
    setMeteorConfig(saved);
    if (override === undefined) delete process.env.METEOR_MODERN;
    else process.env.METEOR_MODERN = override;
  }
});

define("builder - unsupported exclusive creation uses the normal copy", async () => {
  const root = files.mkdtemp("copy-fallback-");
  const from = files.pathJoin(root, "node_modules");
  const outputPath = files.pathJoin(root, "bundle");
  files.mkdir_p(from);
  files.writeFile(files.pathJoin(from, "data"), "original");
  const builder = new Builder({ outputPath });
  await builder.init();
  const write = files.writeFile;
  let attempted = false;
  try {
    files.writeFile = (name, data, options) => {
      if (options?.flag === "wx") {
        attempted = true;
        throw Object.assign(new Error("unsupported"), { code: "ENOTSUP", syscall: "open" });
      }
      return write(name, data, options);
    };
    await builder.copyNodeModulesDirectory({ from, to: "node_modules", fastDependencyCopy: true });
  } finally {
    files.writeFile = write;
  }
  await builder.complete();
  assert.ok(attempted);
  assert.equal(files.readFile(files.pathJoin(outputPath, "node_modules/data"), "utf8"), "original");
});

define("builder - fresh dependency copies preserve files and support later rebuilds", async () => {
  const root = files.mkdtemp("copy-dependencies-");
  const outputPath = files.pathJoin(root, "bundle");
  const from = files.pathJoin(root, "node_modules");
  const pkg = files.pathJoin(from, "example");
  files.mkdir_p(pkg);
  const bytes = Buffer.from([0, 255, 13, 10]);
  files.writeFile(files.pathJoin(pkg, "data"), bytes);
  files.writeFile(files.pathJoin(pkg, "run"), "run", { mode: 0o755 });
  files.writeFile(files.pathJoin(pkg, "discard"), "discard");
  files.writeFile(files.pathJoin(pkg, "replaced"), "old");
  files.writeFile(files.pathJoin(pkg, "vanish"), "gone");
  const npmDiscards = new NpmDiscards();
  npmDiscards.merge({ example: ["/discard"] });
  const options = { from, to: "node_modules", npmDiscards, fastDependencyCopy: true };
  const builder = new Builder({ outputPath });
  await builder.init();
  await builder.copyNodeModulesDirectory({
    ...options,
    filter(path) {
      // Simulate npm replacing a source between traversal and copying.
      if (files.pathBasename(path) === "vanish") files.unlink(path);
      if (files.pathBasename(path) === "replaced") {
        files.unlink(path);
        files.mkdir(path);
      }
      return true;
    },
  });
  await builder.complete();
  const dest = files.pathJoin(outputPath, "node_modules/example");
  assert.deepEqual(files.readdir(dest).sort(), ["data", "run"]);
  assert.deepEqual(files.readFile(files.pathJoin(dest, "data")), bytes);
  if (process.platform !== "win32") {
    assert.equal(files.stat(files.pathJoin(dest, "run")).mode & 0o777, 0o777 & ~process.umask());
    assert.equal(files.stat(files.pathJoin(dest, "data")).mode & 0o777, 0o666 & ~process.umask());
  }
  assert.equal(Object.keys(builder.writtenHashes).length, 0);

  files.writeFile(files.pathJoin(pkg, "data"), "changed");
  const rebuild = new Builder({ outputPath, previousBuilder: builder, forceInPlaceBuild: true });
  await rebuild.init();
  await rebuild.copyNodeModulesDirectory(options);
  await rebuild.complete();
  assert.ok(rebuild.writtenHashes["node_modules/example/data"]);
  assert.equal(files.readFile(files.pathJoin(dest, "data"), "utf8"), "changed");
});

define("builder - fast dependency copies keep the existing overwrite order", async () => {
  const root = files.mkdtemp("copy-overlap-");
  const outputPath = files.pathJoin(root, "bundle");
  const builder = new Builder({ outputPath });
  await builder.init();
  for (const [name, alias] of [["first", "Case"], ["second", "case"]]) {
    const from = files.pathJoin(root, name);
    files.mkdir_p(from);
    files.writeFile(files.pathJoin(from, "shared"), name);
    files.writeFile(files.pathJoin(from, alias), name);
    await builder.copyNodeModulesDirectory({ from, to: "node_modules", fastDependencyCopy: true });
  }
  await builder.complete();
  const read = name => files.readFile(files.pathJoin(outputPath, "node_modules", name), "utf8");
  assert.equal(read("shared"), "second");
  assert.equal(read("case"), "second");
  const caseSensitive = !files.exists(files.pathJoin(root, "first", "case"));
  assert.equal(read("Case"), caseSensitive ? "first" : "second");
});
