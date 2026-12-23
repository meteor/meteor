const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function findExecutable(name) {
  if (name === 'node' && process.version && !process.versions?.bun) {
    return process.execPath;
  }
  if (name === 'bun' && process.versions?.bun) {
    return process.execPath;
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return null;
}

function createChildScript(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-ipc-fixture-'));
  const scriptPath = path.join(dir, 'child-worker.js');

  const content = `
let isCleanExit = false;

process.on('message', (msg) => {
  if (msg.topic === 'ping') {
    process.send({
      topic: 'pong',
      payload: {
        received: msg.payload,
        runtime: typeof Bun !== 'undefined' ? 'bun' : 'node',
      },
    });
  }
});

process.on('SIGTERM', () => {
  isCleanExit = true;
  process.exit(0);
});
`;

  fs.writeFileSync(scriptPath, content, 'utf8');

  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return scriptPath;
}

function runIpcScenario(executable, scriptPath, isBun = false) {
  return new Promise((resolve, reject) => {
    const spawnOpts = {
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    };
    if (isBun) {
      spawnOpts.serialization = 'json';
    }

    const child = spawn(executable, [scriptPath], spawnOpts);
    let receivedPong = null;

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for IPC response from ${executable}`));
    }, 5000);

    child.on('message', (msg) => {
      if (msg.topic === 'pong') {
        receivedPong = msg.payload;
        // Verify graceful shutdown
        child.kill('SIGTERM');
      }
    });

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ receivedPong, code, signal });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    // Send test ping to child
    child.send({
      topic: 'ping',
      payload: { testId: 'core-ipc-42', value: 'hello-ipc' },
    });
  });
}

test('Parent to Node child IPC exchanges JSON messages and terminates cleanly', async (t) => {
  const nodePath = findExecutable('node');
  if (!nodePath) {
    t.skip('Node executable not found in PATH');
    return;
  }

  const scriptPath = createChildScript(t);
  const result = await runIpcScenario(nodePath, scriptPath, false);

  assert.ok(result.receivedPong, 'Pong payload must be received');
  assert.equal(result.receivedPong.runtime, 'node');
  assert.equal(result.receivedPong.received.testId, 'core-ipc-42');
  assert.equal(result.receivedPong.received.value, 'hello-ipc');
  assert.equal(result.code, 0, 'child must exit cleanly with code 0');
  assert.ok(!result.signal, 'child must not be terminated by a signal');
});

test('Parent to Bun child IPC exchanges JSON messages via serialization:json and terminates cleanly', async (t) => {
  const bunPath = findExecutable('bun');
  if (!bunPath) {
    t.skip('Bun executable not found in PATH');
    return;
  }

  const scriptPath = createChildScript(t);
  const result = await runIpcScenario(bunPath, scriptPath, true);

  assert.ok(result.receivedPong, 'Pong payload must be received from Bun');
  assert.equal(result.receivedPong.runtime, 'bun');
  assert.equal(result.receivedPong.received.testId, 'core-ipc-42');
  assert.equal(result.receivedPong.received.value, 'hello-ipc');
  assert.equal(result.code, 0, 'child must exit cleanly with code 0');
  assert.ok(!result.signal, 'child must not be terminated by a signal');
});

function createParentPidFixture(t) {
  const { pathToFileURL } = require('node:url');
  const loaderPath = path.resolve(__dirname, '../../../tools/static-assets/server/esm-loader.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-parent-pid-fixture-'));
  const serverDir = path.join(root, 'programs', 'server');

  function write(rel, body) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }

  write('package.json', JSON.stringify({ type: 'module' }));
  write('star.json', JSON.stringify({ gitCommitHash: 'test-parent-pid-hash' }));
  write('programs/server/config.json', JSON.stringify({ appId: 'test-app', clientArchs: [] }));
  write('programs/server/program.json', JSON.stringify({
    load: [
      { path: 'packages/core-runtime.js' },
      { path: 'packages/app.js' },
    ],
  }));
  write('programs/server/packages/core-runtime.js', `
globalThis.Package = globalThis.Package || {};
globalThis.Package['core-runtime'] = {
  queue() {},
  waitUntilAllLoaded() { return null; },
};
`);
  write('programs/server/packages/app.js', `
globalThis.main = function () {
  setInterval(() => {}, 10000);
  console.log('READY');
  return 'DAEMON';
};
`);

  const entryPath = path.join(root, 'index.mjs');
  write('index.mjs', `
import { boot } from ${JSON.stringify(pathToFileURL(loaderPath).href)};
await boot(${JSON.stringify(serverDir)});
`);

  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  return entryPath;
}

function runInvalidParentPidScenario(executable, entryPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [entryPath], {
      env: { ...process.env, METEOR_PARENT_PID: 'foobar' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${executable} to reject invalid METEOR_PARENT_PID`));
    }, 5000);

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function runDeadParentPidScenario(t, runtimeExecutable, parentExecutable, entryPath) {
  return new Promise((resolve, reject) => {
    const dummyParent = spawn(parentExecutable, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore',
    });
    let child = null;
    let settled = false;

    const cleanup = () => {
      try {
        if (dummyParent.exitCode === null) dummyParent.kill('SIGKILL');
      } catch {}
      try {
        if (child && child.exitCode === null) child.kill('SIGKILL');
      } catch {}
    };
    t.after(cleanup);

    let stdout = '';
    let stderr = '';
    let parentKilled = false;
    let exitTimer = null;

    const readyTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for READY from ${runtimeExecutable}. stderr: ${stderr}`));
      }
    }, 5000);

    child = spawn(runtimeExecutable, [entryPath], {
      env: { ...process.env, METEOR_PARENT_PID: String(dummyParent.pid) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (!parentKilled && stdout.includes('READY')) {
        parentKilled = true;
        clearTimeout(readyTimer);
        dummyParent.kill('SIGKILL');
        exitTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error(`Timed out waiting for ${runtimeExecutable} to exit after parent died. stderr: ${stderr}`));
          }
        }, 7000);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(readyTimer);
      clearTimeout(exitTimer);
      cleanup();
      resolve({ code, signal, stderr });
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(readyTimer);
      clearTimeout(exitTimer);
      cleanup();
      reject(err);
    });
  });
}

test('ESM loader rejects invalid METEOR_PARENT_PID on Node', async (t) => {
  const nodePath = findExecutable('node');
  if (!nodePath) {
    t.skip('Node executable not found in PATH');
    return;
  }

  const entryPath = createParentPidFixture(t);
  const result = await runInvalidParentPidScenario(nodePath, entryPath);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /METEOR_PARENT_PID must be a valid process ID\./);
});

test('ESM loader exits when METEOR_PARENT_PID dies on Node', async (t) => {
  const nodePath = findExecutable('node');
  if (!nodePath) {
    t.skip('Node executable not found in PATH');
    return;
  }

  const entryPath = createParentPidFixture(t);
  const result = await runDeadParentPidScenario(t, nodePath, nodePath, entryPath);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Parent process is dead! Exiting\./);
});

test('ESM loader rejects invalid METEOR_PARENT_PID on Bun', async (t) => {
  const bunPath = findExecutable('bun');
  if (!bunPath) {
    t.skip('Bun executable not found in PATH');
    return;
  }

  const entryPath = createParentPidFixture(t);
  const result = await runInvalidParentPidScenario(bunPath, entryPath);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /METEOR_PARENT_PID must be a valid process ID\./);
});

test('ESM loader exits when METEOR_PARENT_PID dies on Bun', async (t) => {
  const bunPath = findExecutable('bun');
  const nodePath = findExecutable('node');
  if (!bunPath) {
    t.skip('Bun executable not found in PATH');
    return;
  }
  if (!nodePath) {
    t.skip('Node executable not found in PATH');
    return;
  }

  const entryPath = createParentPidFixture(t);
  const result = await runDeadParentPidScenario(t, bunPath, nodePath, entryPath);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Parent process is dead! Exiting\./);
});
