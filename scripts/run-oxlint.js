/**
 * Run oxlint against explicit file paths expanded from `.oxlintignore`.
 *
 * Why: `oxlint` traverses parent directories above the repository `.git` root
 * into outer `.gitignore` or `.git/info/exclude` files (for example when `$HOME`
 * tracks dotfiles and ignores `Repositories/`). Passing `.` or directory names
 * under that layout makes `oxlint` return zero files and exit with error code 1.
 *
 * Keeping `.oxlintignore` as the single source of truth, this script reads
 * positive `!` allowlist roots, collects lintable files inside those roots,
 * and invokes `oxlint --ignore-path .oxlintignore <files>`. When explicit paths
 * are passed on the command line, those paths are expanded and forwarded.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const LINTABLE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
]);

const SKIPPED_DIR_NAMES = new Set(["node_modules", ".npm", ".git"]);

const VALUE_FLAGS = new Set([
  "--ignore-path",
  "--ignore-pattern",
  "--config",
  "-c",
  "--format",
  "-f",
  "--threads",
  "--tsconfig",
  "--max-warnings",
  "-A",
  "-W",
  "-D",
  "--allow",
  "--warn",
  "--deny",
]);

function parseAllowlistedRoots(ignoreFilePath) {
  const content = fs.readFileSync(ignoreFilePath, "utf8");
  const roots = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.startsWith("!")) {
      continue;
    }

    const normalized = line.slice(1).replace(/\/+$/, "");
    if (normalized) {
      roots.push(normalized);
    }
  }

  return roots;
}

function isSkippedDirName(dirName) {
  return SKIPPED_DIR_NAMES.has(dirName) || dirName.startsWith(".build");
}

function toRepoPosixPath(repoRoot, absPath) {
  return path.relative(repoRoot, absPath).split(path.sep).join("/");
}

function isContainedRealPath(realRepoRoot, targetPath) {
  let realTarget;
  try {
    realTarget = fs.realpathSync(targetPath);
  } catch {
    return false;
  }
  return (
    realTarget === realRepoRoot ||
    realTarget.startsWith(`${realRepoRoot}${path.sep}`)
  );
}

function walkDirectory(repoRoot, dirPath, collected, realRepoRoot) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (isSkippedDirName(entry.name)) {
        continue;
      }
      walkDirectory(repoRoot, fullPath, collected, realRepoRoot);
      continue;
    }

    if (entry.isSymbolicLink()) {
      if (!isContainedRealPath(realRepoRoot, fullPath)) {
        continue;
      }
      try {
        if (!fs.statSync(fullPath).isFile()) {
          continue;
        }
      } catch {
        continue;
      }
    } else if (!entry.isFile()) {
      continue;
    }

    const ext = path.extname(entry.name);
    if (!LINTABLE_EXTENSIONS.has(ext) || entry.name.endsWith(".docs.js")) {
      continue;
    }

    collected.add(toRepoPosixPath(repoRoot, fullPath));
  }
}

function collectLintableFiles(repoRoot, relativeRoots, options = {}) {
  const { allowUnfilteredFiles = false } = options;
  const collected = new Set();
  const realRepoRoot = fs.realpathSync(repoRoot);

  for (const relRoot of relativeRoots) {
    const targetPath = path.resolve(repoRoot, relRoot);
    let stat;
    try {
      stat = fs.statSync(targetPath);
    } catch {
      continue;
    }

    if (!isContainedRealPath(realRepoRoot, targetPath)) {
      continue;
    }

    if (stat.isDirectory()) {
      walkDirectory(repoRoot, targetPath, collected, realRepoRoot);
    } else if (stat.isFile()) {
      const ext = path.extname(targetPath);
      const isDocsBundle = targetPath.endsWith(".docs.js");
      if (
        allowUnfilteredFiles ||
        (LINTABLE_EXTENSIONS.has(ext) && !isDocsBundle)
      ) {
        collected.add(toRepoPosixPath(repoRoot, targetPath));
      }
    }
  }

  return Array.from(collected).sort();
}

function splitCliArgs(argv) {
  const flags = [];
  const positional = [];
  let seenDoubleDash = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (seenDoubleDash) {
      positional.push(arg);
      continue;
    }

    if (arg === "--") {
      seenDoubleDash = true;
      continue;
    }

    if (arg.startsWith("-")) {
      flags.push(arg);
      if (VALUE_FLAGS.has(arg) && i + 1 < argv.length) {
        i += 1;
        flags.push(argv[i]);
      }
      continue;
    }

    positional.push(arg);
  }

  return { flags, positional };
}

function resolveOxlintBin(
  repoRoot,
  fallbackRepoRoot = path.resolve(__dirname, ".."),
) {
  if (process.env.OXLINT_BIN) {
    return process.env.OXLINT_BIN;
  }

  const binName = process.platform === "win32" ? "oxlint.cmd" : "oxlint";
  const localBin = path.join(repoRoot, "node_modules", ".bin", binName);
  if (fs.existsSync(localBin)) {
    return localBin;
  }

  return path.join(fallbackRepoRoot, "node_modules", ".bin", binName);
}

function resolveOxlintInvocation(
  repoRoot,
  fallbackRepoRoot = path.resolve(__dirname, ".."),
) {
  if (process.env.OXLINT_BIN) {
    const explicit = process.env.OXLINT_BIN;
    if (process.platform === "win32" && /\.(?:[cm]?js)$/i.test(explicit)) {
      return { command: process.execPath, prefixArgs: [explicit] };
    }
    return { command: explicit, prefixArgs: [] };
  }

  for (const candidateRoot of [repoRoot, fallbackRepoRoot]) {
    const jsEntry = path.join(
      candidateRoot,
      "node_modules",
      "oxlint",
      "bin",
      "oxlint",
    );
    if (fs.existsSync(jsEntry)) {
      return { command: process.execPath, prefixArgs: [jsEntry] };
    }
  }

  return {
    command: resolveOxlintBin(repoRoot, fallbackRepoRoot),
    prefixArgs: [],
  };
}

function getExplicitIgnorePath(flags) {
  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i];
    if (flag.startsWith("--ignore-path=")) {
      return flag.slice("--ignore-path=".length);
    }
    if (flag === "--ignore-path" && i + 1 < flags.length) {
      return flags[i + 1];
    }
  }
  return null;
}

function runOxlint(argv = [], options = {}) {
  const repoRoot = options.repoRoot || process.cwd();
  const defaultIgnoreFile = path.join(repoRoot, ".oxlintignore");
  const { flags, positional } = splitCliArgs(argv);

  const explicitIgnore = getExplicitIgnorePath(flags);
  const hasNoIgnore = flags.includes("--no-ignore");
  const ignoreFile = explicitIgnore
    ? path.resolve(repoRoot, explicitIgnore)
    : defaultIgnoreFile;

  const targetFiles =
    positional.length > 0
      ? collectLintableFiles(repoRoot, positional, {
          allowUnfilteredFiles: true,
        })
      : collectLintableFiles(repoRoot, parseAllowlistedRoots(ignoreFile));

  if (targetFiles.length === 0) {
    process.stderr.write(
      `run-oxlint: no lintable files found (ignore file: ${ignoreFile}).\n`,
    );
    return 1;
  }

  const oxlintArgs = [];
  if (!explicitIgnore && !hasNoIgnore) {
    oxlintArgs.push("--ignore-path", defaultIgnoreFile);
  }
  oxlintArgs.push(...flags, ...targetFiles);

  const invocation = resolveOxlintInvocation(repoRoot);
  const spawn = options.spawnSync || spawnSync;
  const result = spawn(
    invocation.command,
    [...invocation.prefixArgs, ...oxlintArgs],
    {
      cwd: repoRoot,
      stdio: options.stdio || "inherit",
      shell: false,
    },
  );

  if (result.error) {
    process.stderr.write(
      `run-oxlint: failed to execute ${invocation.command}: ${result.error.message}\n`,
    );
    return 1;
  }

  return typeof result.status === "number" ? result.status : 1;
}

if (require.main === module) {
  process.exit(runOxlint(process.argv.slice(2)));
}

module.exports = {
  LINTABLE_EXTENSIONS,
  SKIPPED_DIR_NAMES,
  parseAllowlistedRoots,
  collectLintableFiles,
  splitCliArgs,
  resolveOxlintBin,
  resolveOxlintInvocation,
  runOxlint,
};
