// Required before install-babel. Use only built-ins and bootstrap helpers.
const fs = require("fs");
const path = require("path");
const { createHash, randomUUID } = require("crypto");
const { findAppPackages } = require("../cli/dev-bundle");
const { resolveModernConfig } = require("./modern-config");

function getToolModernConfig() {
  try {
    const packages = findAppPackages(process.cwd());
    const root = packages ? path.dirname(path.dirname(packages)) : process.cwd();
    const file = path.join(root, "package.json");
    const pkg = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8"));
    return resolveModernConfig(pkg?.meteor?.modern);
  } catch {
    // Let the regular CLI report invalid configuration in its usual place.
    return {};
  }
}

function shouldCache(modern = getToolModernConfig()) {
  const override = process.env.METEOR_TOOL_ENABLE_REIFY_RUNTIME_CACHE;
  return override === undefined ? !!modern.toolRuntimeCache : override === "true";
}

// Persist only SHA-256 fingerprints of sources that Reify left unchanged.
// One bounded file per tool installation, never cached executable code.
const MAX_ENTRIES = 4096;
const digest = value => createHash("sha256").update(value).digest("hex");

function readIndex(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > (MAX_ENTRIES + 1) * 65) return [];
    const data = fs.readFileSync(file, "utf8");
    const body = data.slice(65);
    if (data.slice(0, 65) === digest(body) + "\n") {
      const entries = body.split("\n");
      if (entries.length <= MAX_ENTRIES && entries.every(key => /^[a-f0-9]{64}$/.test(key))) {
        return entries;
      }
    }
  } catch {
    // A missing, inaccessible or corrupt index is a cold start.
  }
  return [];
}

function writeIndex(file, entries) {
  let temp;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const body = [...entries].join("\n");
    fs.writeFileSync(temp, `${digest(body)}\n${body}`, { flag: "wx", mode: 0o600 });
    // Concurrent launches may replace one another's hints, never a partial file.
    fs.renameSync(temp, file);
  } catch {
    if (temp) {
      try { fs.unlinkSync(temp); } catch {}
    }
  }
}

function wrapToolCompiler(root, compile, version) {
  const file = path.join(root, ".reify-cache", "tool-identical-v1");
  const tools = path.join(root, "tools") + path.sep;
  const bundle = path.join(root, "dev_bundle") + path.sep;
  const prefix = `${version}\0${process.version}\0${process.env.REIFY_TLA === "true"}\0`;
  const entries = new Set(readIndex(file));
  let pending = false;
  function flush() {
    if (pending) writeIndex(file, entries);
    pending = false;
  }

  return function compileTool(content, filename) {
    if (typeof content !== "string" || typeof filename !== "string" ||
        !(filename.startsWith(tools) || filename.startsWith(bundle))) {
      return compile(content);
    }

    // Hash the actual _compile input, including any earlier Babel transform.
    // File metadata alone cannot detect same-size edits with a restored mtime.
    let key;
    try {
      key = createHash("sha256").update(prefix).update(content, "utf16le").digest("hex");
    } catch {
      return compile(content);
    }
    if (entries.has(key)) return { content, identical: true };

    const result = compile(content);
    if (result.identical) {
      entries.add(key);
      if (entries.size > MAX_ENTRIES) entries.delete(entries.values().next().value);
      if (!pending) {
        pending = true;
        // A short CLI command can exit before the next event-loop turn.
        process.once("exit", flush);
        setImmediate(() => {
          process.removeListener("exit", flush);
          flush();
        }).unref();
      }
    }
    return result;
  };
}

module.exports = { getToolModernConfig, shouldCache, wrapToolCompiler };
