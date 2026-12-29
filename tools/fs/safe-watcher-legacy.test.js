const EventEmitter = require("node:events");
const fs = require("node:fs");

const mockWatchFile = jest.fn(() => {
  const emitter = new EventEmitter();
  return emitter;
});
const mockUnwatchFile = jest.fn();
const mockArrowWarn = jest.fn();

jest.mock("../tool-env/profile", () => ({
  Profile: (_name, fn) => fn,
}));

jest.mock("./files", () => ({
  convertToOSPath: (p) => p,
  watchFile: (...args) => mockWatchFile(...args),
  unwatchFile: (...args) => mockUnwatchFile(...args),
}));

jest.mock("../utils/archinfo", () => ({
  matches: () => true,
  host: () => "os.linux.x86_64",
}));

jest.mock("../console/console.js", () => ({
  Console: {
    isHeadless: () => false,
    arrowWarn: (...args) => mockArrowWarn(...args),
    url: (u) => u,
  },
}));

const legacyWatcher = require("./safe-watcher-legacy.ts");

describe("safe-watcher-legacy using built-in fs.watch and watchFile", () => {
  afterEach(() => {
    legacyWatcher.closeAllWatchers();
    jest.restoreAllMocks();
    mockWatchFile.mockClear();
    mockUnwatchFile.mockClear();
    mockArrowWarn.mockClear();
  });

  test("watches prioritized files via built-in fs.watch and cleans up via closeAllWatchers", () => {
    const fakeFsWatcher = new EventEmitter();
    fakeFsWatcher.close = jest.fn();
    let capturedListener = null;

    const fsWatchSpy = jest.spyOn(fs, "watch").mockImplementation((_p, _opts, listener) => {
      capturedListener = listener;
      return fakeFsWatcher;
    });

    const cb = jest.fn();
    const handle = legacyWatcher.watch("/app/server/main.js", cb);
    expect(mockWatchFile).toHaveBeenCalledTimes(1);

    // Emit initial poll stat change so file becomes prioritized and uses fs.watch.
    const pollCallback = mockWatchFile.mock.calls[0][2];
    pollCallback({ ino: 1, mtime: new Date(2000) }, { ino: 1, mtime: new Date(1000) });
    expect(cb).toHaveBeenCalledWith("change");
    expect(fsWatchSpy).toHaveBeenCalledTimes(1);

    // Native fs.watch events fire callbacks and "rename" unwatch/rewatch cleanly.
    capturedListener("change", "main.js");
    expect(cb).toHaveBeenCalledTimes(2);
    capturedListener("rename", "main.js");
    expect(cb).toHaveBeenCalledWith("rename");
    expect(fakeFsWatcher.close).toHaveBeenCalledTimes(1);

    // Emit an ENOSPC error on fs.watch; must not throw and should warn.
    const fakeFsWatcher2 = new EventEmitter();
    fakeFsWatcher2.close = jest.fn();
    fsWatchSpy.mockImplementationOnce((_p, _opts, _listener) => fakeFsWatcher2);
    capturedListener("change", "main.js");
    const err = Object.assign(new Error("no space"), { code: "ENOSPC" });
    expect(() => fakeFsWatcher2.emit("error", err)).not.toThrow();
    expect(mockArrowWarn).toHaveBeenCalledTimes(1);

    handle.close();
    legacyWatcher.closeAllWatchers();
    expect(mockUnwatchFile).toHaveBeenCalled();
  });

  test("survives synchronous ENOSPC throw from fs.watch and keeps addWatchRoot as safe no-op", () => {
    jest.spyOn(fs, "watch").mockImplementation(() => {
      throw Object.assign(new Error("watch ENOSPC"), { code: "ENOSPC" });
    });

    const cb = jest.fn();
    legacyWatcher.watch("/app/server/other.js", cb);
    const pollCallback = mockWatchFile.mock.calls[0][2];
    expect(() =>
      pollCallback({ ino: 2, mtime: new Date(2000) }, { ino: 2, mtime: new Date(1000) })
    ).not.toThrow();
    expect(cb).toHaveBeenCalledWith("change");
    expect(() => legacyWatcher.addWatchRoot("/app")).not.toThrow();
  });

  test("unregisters polling listener and stops delivering events when handle closes", () => {
    jest.useFakeTimers();
    try {
      jest.spyOn(fs, "watch").mockImplementation(() => {
        throw Object.assign(new Error("watch ENOSPC"), { code: "ENOSPC" });
      });

      const cb = jest.fn();
      const handle = legacyWatcher.watch("/app/server/close-check.js", cb);
      const pollCallback = mockWatchFile.mock.calls[0][2];

      handle.close();
      jest.runAllTimers();
      expect(mockUnwatchFile).toHaveBeenCalledWith("/app/server/close-check.js");

      pollCallback({ ino: 3, mtime: new Date(3000) }, { ino: 3, mtime: new Date(1000) });
      expect(cb).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
