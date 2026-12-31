const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sendSignal } = require('../../../packages/tools-core/lib/process.js');

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function killTree(pid) {
  if (!pid) {
    return;
  }

  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
    });
  } catch (e) {
    // The process may already have exited.
  }
}

function waitForPid(stream) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for the grandchild pid'));
    }, 5000);

    stream.on('data', (chunk) => {
      output += chunk.toString();
      const match = output.match(/(?:^|\n)(\d+)\r?\n/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
  });
}

const describeWindows = process.platform === 'win32' ? describe : describe.skip;

describeWindows('sendSignal on Windows', () => {
  it('stops a shell-spawned grandchild process', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-process-tree-'));
    const cmdPath = path.join(dir, 'hold.cmd');
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" -e "console.log(process.pid); setInterval(() => {}, 1000);"\r\n`,
    );

    const proc = spawn('"' + cmdPath + '"', [], {
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let grandchildPid;
    try {
      grandchildPid = await waitForPid(proc.stdout);
      expect(isPidAlive(grandchildPid)).toBe(true);

      sendSignal(proc, 'SIGTERM');

      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && isPidAlive(grandchildPid)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(isPidAlive(grandchildPid)).toBe(false);
    } finally {
      killTree(grandchildPid);
      killTree(proc.pid);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
