// Location checks for meteor reset.
const fs = require('fs');
const path = require('path');
const files = require('../fs/files');

// The location checks below work on OS paths. On Windows the native realpath
// turns a mapped drive such as Z:\app into a UNC path such as
// \\server\share\app, which Meteor's standard paths cannot represent.

// fs.realpathSync (and files.realpath) resolves ".." in a symlink target as
// text, but the OS follows the link first, so a link like "x/s/.." can make
// them name different directories. The native realpath matches the OS, which
// is what resolves the path when reset deletes it. It returns null for any
// path the OS cannot resolve, so reset skips what it cannot check.
function realpathOrNull(p) {
  try {
    return fs.realpathSync.native(files.convertToOSPath(p));
  } catch {
    return null;
  }
}

// NTFS file IDs can exceed 2^53, so a plain stat rounds them and two
// directories can get the same inode number.
function statOrNull(p) {
  return fs.statSync(p, { bigint: true, throwIfNoEntry: false }) || null;
}

// Returns true if dir or one of its ancestors is the directory that stat
// describes. It compares device and inode numbers because two path strings can
// name one directory, such as ".METEOR" on a case-insensitive disk.
function isSameOrInside(dir, stat) {
  for (;;) {
    const dirStat = statOrNull(dir);
    if (dirStat && dirStat.dev === stat.dev && dirStat.ino === stat.ino) {
      return true;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

// Only a ".." segment leaves parent, so a name such as "..build" is below it.
function isBelow(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Returns the real path of appDir as an OS path, or null if the OS cannot
// resolve it.
exports.resolveAppDir = function (appDir) {
  const realAppDir = realpathOrNull(appDir);
  return realAppDir && statOrNull(realAppDir) ? realAppDir : null;
};

// The project can ship .meteor or .meteor/local as a link. Returns the first
// local dir that is inside the app but resolves outside it, as
// { rel, realPath }, or null if there is none.
exports.findLocalDirOutsideApp = function (appDir, realAppDir, localDirs) {
  const appStat = statOrNull(realAppDir);
  for (const rel of localDirs) {
    const localDir = files.pathResolve(appDir, rel);
    // A METEOR_LOCAL_DIR outside the app is the user's choice, not the
    // project's. Compare inodes so that another name for the app dir counts.
    if (!isSameOrInside(files.convertToOSPath(localDir), appStat)) continue;
    const realPath = realpathOrNull(localDir);
    if (realPath && !isBelow(realAppDir, realPath)) return { rel, realPath };
  }
  return null;
};

// The project controls the names reset deletes and can ship any of them as a
// link. Returns the paths that resolve below the app and do not overlap
// Meteor's local dirs or the development database in them, which can be a
// link to another place in the app.
exports.keepResetPathsInsideApp = function (realAppDir, localDirs, paths) {
  const keptDirs = localDirs
    .flatMap((dir) => [dir, files.pathJoin(dir, 'db')])
    .map(realpathOrNull)
    .filter(Boolean)
    .map((dir) => ({ dir, stat: statOrNull(dir) }));

  const overlapsKeptDir = (realPath) => {
    const stat = statOrNull(realPath);
    return keptDirs.some((kept) =>
      isSameOrInside(realPath, kept.stat) || isSameOrInside(kept.dir, stat));
  };

  return paths.filter((p) => {
    const realPath = realpathOrNull(p);
    return realPath !== null &&
      isBelow(realAppDir, realPath) &&
      !overlapsKeptDir(realPath);
  });
};
