'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ENSURE_SCRIPT = path.resolve(__dirname, 'ensure-dev-bundle.sh');

function createFixtureRepo({
  bundleVersion = '26.15.0.1',
  nodeScriptExitCode = 0,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-dev-bundle-test-'));
  const scriptsDir = path.join(root, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });

  fs.writeFileSync(
    path.join(root, 'meteor'),
    `#!/usr/bin/env bash\nBUNDLE_VERSION=${bundleVersion}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(scriptsDir, 'build-dev-bundle-common.sh'),
    'NODE_VERSION=26.15.0\nMONGO_VERSION_64BIT=8.0.29\nNPM_VERSION=11.20.0\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(scriptsDir, 'generate-dev-bundle.sh'),
    '#!/usr/bin/env bash\necho real-generator\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(scriptsDir, 'dev-bundle-tool-package.js'),
    'module.exports = { name: "tool" };\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(scriptsDir, 'dev-bundle-server-package.js'),
    'module.exports = { name: "server" };\n',
    'utf8'
  );

  const countFile = path.join(root, 'build-count.txt');
  const envLogFile = path.join(root, 'build-env.txt');
  const stubGenerator = path.join(root, 'stub-generate.sh');
  fs.writeFileSync(
    stubGenerator,
    `#!/usr/bin/env bash
set -euo pipefail
count=0
if [ -f "${countFile}" ]; then
  count=$(cat "${countFile}")
fi
echo $((count + 1)) > "${countFile}"
printf 'REUSE=%s\\nOUT=%s\\n' "\${DEV_BUNDLE_REUSE_DIR:-}" "\${DEV_BUNDLE_OUTPUT_DIR:-}" > "${envLogFile}"
mkdir -p "\${DEV_BUNDLE_OUTPUT_DIR}/bin"
cat <<'NODE_EOF' > "\${DEV_BUNDLE_OUTPUT_DIR}/bin/node"
#!/usr/bin/env bash
exit ${nodeScriptExitCode}
NODE_EOF
chmod +x "\${DEV_BUNDLE_OUTPUT_DIR}/bin/node"
printf '%s\\n' "${bundleVersion}" > "\${DEV_BUNDLE_OUTPUT_DIR}/.bundle_version.txt"
`,
    'utf8'
  );
  fs.chmodSync(stubGenerator, 0o755);

  return { root, countFile, envLogFile, stubGenerator };
}

function runEnsure(repoRoot, stubGenerator, targetDir) {
  return execFileSync('bash', [ENSURE_SCRIPT], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      DEV_BUNDLE_TARGET_DIR: targetDir,
      DEV_BUNDLE_GENERATE_SCRIPT: stubGenerator,
      DEV_BUNDLE_SKIP_VERIFY: '1',
    },
  });
}

describe('ensure-dev-bundle', () => {
  it('rebuilds when dev_bundle is missing, passes reuse/output env vars, and stamps hash', () => {
    const { root, countFile, envLogFile, stubGenerator } = createFixtureRepo();
    const targetDir = path.join(root, 'dev_bundle');

    try {
      runEnsure(root, stubGenerator, targetDir);

      expect(fs.readFileSync(countFile, 'utf8').trim()).toBe('1');
      const envLog = fs.readFileSync(envLogFile, 'utf8');
      expect(envLog).toContain(`REUSE=${targetDir}`);
      expect(envLog).toContain(`OUT=${targetDir}`);
      expect(
        fs.readFileSync(path.join(targetDir, '.dev_bundle_inputs_hash'), 'utf8').trim()
      ).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips rebuild when bundle version and inputs hash match', () => {
    const { root, countFile, stubGenerator } = createFixtureRepo();
    const targetDir = path.join(root, 'dev_bundle');

    try {
      runEnsure(root, stubGenerator, targetDir);
      const secondOutput = runEnsure(root, stubGenerator, targetDir);

      expect(fs.readFileSync(countFile, 'utf8').trim()).toBe('1');
      expect(secondOutput).toContain('skipping rebuild');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rebuilds when inputs change or cached bundle version disagrees', () => {
    const { root, countFile, stubGenerator } = createFixtureRepo();
    const targetDir = path.join(root, 'dev_bundle');

    try {
      runEnsure(root, stubGenerator, targetDir);
      expect(fs.readFileSync(countFile, 'utf8').trim()).toBe('1');

      fs.writeFileSync(
        path.join(root, 'scripts', 'dev-bundle-tool-package.js'),
        'module.exports = { name: "tool", changed: true };\n',
        'utf8'
      );
      runEnsure(root, stubGenerator, targetDir);
      expect(fs.readFileSync(countFile, 'utf8').trim()).toBe('2');

      fs.writeFileSync(
        path.join(targetDir, '.bundle_version.txt'),
        '26.15.0.0\n',
        'utf8'
      );
      runEnsure(root, stubGenerator, targetDir);
      expect(fs.readFileSync(countFile, 'utf8').trim()).toBe('3');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
