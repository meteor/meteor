const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wrapperPath = path.resolve(
  __dirname,
  '../../../packages/meteor/flush-buffers-on-exit-in-windows.js',
);

function runExitChild(layers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-flush-exit-'));
  const scriptPath = path.join(dir, 'child.js');
  const logPath = path.join(dir, 'out.log');

  fs.writeFileSync(
    scriptPath,
    `
      const fs = require('fs');
      const vm = require('vm');
      const source = fs.readFileSync(${JSON.stringify(wrapperPath)}, 'utf8');
      for (let i = 0; i < ${layers}; i++) {
        vm.runInThisContext(source);
      }
      setInterval(() => {}, 1000);
      process.exit(7);
    `,
  );

  const logFd = fs.openSync(logPath, 'w');
  try {
    return spawnSync(process.execPath, [scriptPath], {
      stdio: ['ignore', logFd, logFd],
      timeout: 4000,
    });
  } finally {
    fs.closeSync(logFd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const describeWindows = process.platform === 'win32' ? describe : describe.skip;

describeWindows('Windows process.exit flush wrapper', () => {
  it('exits with the requested code when installed once and stdout is a file', () => {
    const result = runExitChild(1);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(7);
  });

  it('exits with the requested code when installed twice and stdout is a file', () => {
    const result = runExitChild(2);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(7);
  });
});
