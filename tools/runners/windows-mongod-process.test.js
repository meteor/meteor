const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  prepareWindowsMongodSpawn,
  stopMongodProcess,
} = require('./windows-mongod-process.js');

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

describe('prepareWindowsMongodSpawn', () => {
  it('starts mongod.exe directly and leaves paths unquoted', () => {
    expect(
      prepareWindowsMongodSpawn(
        'C:\\Program Files\\Meteor\\mongod',
        'C:\\Program Files\\Meteor\\db',
      ),
    ).toEqual({
      mongodPath: 'C:\\Program Files\\Meteor\\mongod.exe',
      dbPath: 'C:\\Program Files\\Meteor\\db',
      shell: false,
    });
  });

  it('keeps a shell for the fake-mongod.bat self-test stub', () => {
    expect(
      prepareWindowsMongodSpawn(
        'C:\\Program Files\\Meteor\\fake-mongod.bat',
        'C:\\Program Files\\Meteor\\db',
      ),
    ).toEqual({
      mongodPath: '"C:\\Program Files\\Meteor\\fake-mongod.bat"',
      dbPath: '"C:\\Program Files\\Meteor\\db"',
      shell: true,
    });
  });
});

const describeWindows = process.platform === 'win32' ? describe : describe.skip;

describeWindows('stopMongodProcess on Windows', () => {
  it('stops a shell-spawned mongod wrapper and its child process', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-mongod-stop-'));
    const cmdPath = path.join(dir, 'fake-mongod.bat');
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" -e "console.log(process.pid); setInterval(() => {}, 1000);"\r\n`,
    );

    const spawnOptions = prepareWindowsMongodSpawn(cmdPath, dir);
    const proc = spawn(spawnOptions.mongodPath, [], {
      shell: spawnOptions.shell,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let childPid;
    try {
      childPid = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for the mongod child pid'));
        }, 5000);
        proc.stdout.on('data', (chunk) => {
          output += chunk.toString();
          const match = output.match(/(?:^|\n)(\d+)\r?\n/);
          if (match) {
            clearTimeout(timer);
            resolve(Number(match[1]));
          }
        });
      });

      expect(isPidAlive(childPid)).toBe(true);
      stopMongodProcess(proc);

      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && isPidAlive(childPid)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(isPidAlive(childPid)).toBe(false);
    } finally {
      killTree(childPid);
      killTree(proc.pid);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
