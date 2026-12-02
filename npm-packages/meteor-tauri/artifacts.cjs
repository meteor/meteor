const fs = require('node:fs/promises');
const path = require('node:path');

// Tauri also writes installer working files below bundle/. Copy only deliverables.
async function collectArtifacts(bundleDir, outputDir) {
  const outputs = [];
  for (const kind of await fs.readdir(bundleDir, { withFileTypes: true })) {
    if (!kind.isDirectory()) continue;
    const source = path.join(bundleDir, kind.name);
    for (const entry of await fs.readdir(source, { withFileTypes: true })) {
      if (!(entry.isDirectory() && entry.name.endsWith('.app')) &&
          !(entry.isFile() && /\.(dmg|msi|exe|deb|rpm|AppImage|sig|tar\.gz)$/i.test(entry.name))) continue;
      const directory = path.join(outputDir, kind.name);
      await fs.mkdir(directory, { recursive: true });
      const staging = await fs.mkdtemp(path.join(directory, '.artifact-'));
      const destination = path.join(directory, entry.name);
      const backup = path.join(staging, 'previous');
      const staged = path.join(staging, 'new');
      let retainBackup = false;
      try {
        await fs.cp(path.join(source, entry.name), staged, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
        try { await fs.rename(destination, backup); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        try { await fs.rename(staged, destination); }
        catch (error) {
          try { await fs.rename(backup, destination); }
          catch (restore) {
            if (restore.code !== 'ENOENT') {
              retainBackup = true;
              throw new Error('Could not restore the previous artifact at ' + backup, { cause: restore });
            }
          }
          throw error;
        }
        outputs.push(destination);
      } finally {
        if (!retainBackup) await fs.rm(staging, { recursive: true, force: true });
      }
    }
  }
  if (!outputs.length) throw new Error('Tauri produced no desktop package in ' + bundleDir);
  return outputs;
}
module.exports = { collectArtifacts };
