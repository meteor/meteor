const childProcess = require("child_process");

const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Spawn a springboarded Meteor executable, forwarding POSIX termination
 * signals and cleaning up all process listeners once the child finishes.
 */
function spawnSpringboardProcess(executable, args, options = {}) {
  const {
    env = process.env,
    isWindows = process.platform === "win32",
    stdio = "inherit",
    spawn = childProcess.spawn,
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env,
      stdio,
      shell: isWindows,
    });

    let cleanedUp = false;
    const signalHandlers = new Map();

    const cleanup = () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      for (const [signal, handler] of signalHandlers.entries()) {
        process.removeListener(signal, handler);
      }
      signalHandlers.clear();
    };

    if (!isWindows) {
      for (const signal of FORWARDED_SIGNALS) {
        const handler = () => {
          try {
            child.kill(signal);
          } catch {
            // Ignore ESRCH when the child has already exited.
          }
        };
        signalHandlers.set(signal, handler);
        process.on(signal, handler);
      }
    }

    child.once("error", (err) => {
      cleanup();
      reject(err);
    });

    child.once("exit", (code, signal) => {
      cleanup();
      resolve({ code, signal });
    });
  });
}

function exitWithSpringboardResult({ code, signal }) {
  if (signal) {
    try {
      process.kill(process.pid, signal);
    } catch {
      // Fallback to non-zero exit if signal re-delivery fails.
    }
    process.exit(1);
    return;
  }

  process.exit(typeof code === "number" ? code : 1);
}

module.exports = {
  FORWARDED_SIGNALS,
  spawnSpringboardProcess,
  exitWithSpringboardResult,
};
