var child_process = require('child_process');

// Real mongod is an .exe and can be spawned directly. The self-test stub is
// fake-mongod.bat, which still needs a shell on Windows. shell: true makes the
// child cmd.exe, and proc.kill() then leaves mongod running.
function prepareWindowsMongodSpawn(mongodPath, dbPath) {
  var useShell = /\.(bat|cmd)$/i.test(mongodPath);
  var spawnPath = mongodPath;
  var spawnDbPath = dbPath;

  if (!useShell && !/\.exe$/i.test(spawnPath)) {
    spawnPath += '.exe';
  }

  // A Windows shell concatenates the command and args into one string, so
  // paths with spaces must be quoted when a shell is used.
  if (useShell) {
    spawnPath = '"' + spawnPath + '"';
    spawnDbPath = '"' + spawnDbPath + '"';
  }

  return {
    mongodPath: spawnPath,
    dbPath: spawnDbPath,
    shell: useShell,
  };
}

function stopMongodProcess(proc) {
  // On Windows, kill the whole tree so a .bat/.cmd wrapper cannot leave mongod
  // or the fake-mongod node process behind.
  if (process.platform === 'win32' && proc && proc.pid) {
    try {
      child_process.execFileSync(
        'taskkill',
        ['/PID', String(proc.pid), '/T', '/F'],
        { stdio: 'ignore' }
      );
      return;
    } catch (e) {
      // The process may already have exited.
    }
  }

  proc.kill('SIGINT');
}

exports.prepareWindowsMongodSpawn = prepareWindowsMongodSpawn;
exports.stopMongodProcess = stopMongodProcess;
