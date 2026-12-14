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
      outputs.push(await copyArtifact(path.join(source, entry.name), path.join(outputDir, kind.name)));
    }
  }
  if (!outputs.length) throw new Error('Tauri produced no desktop package in ' + bundleDir);
  return outputs;
}

async function copyArtifact(source, directory) {
  await fs.mkdir(directory, { recursive: true });
  const staging = await fs.mkdtemp(path.join(directory, '.artifact-'));
  const destination = path.join(directory, path.basename(source));
  const backup = path.join(staging, 'previous');
  const staged = path.join(staging, 'new');
  let retainBackup = false;
  try {
    await fs.cp(source, staged, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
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
    return destination;
  } finally {
    if (!retainBackup) await fs.rm(staging, { recursive: true, force: true });
  }
}

async function collectMobileArtifacts(project, outputDir, os, args) {
  const debug = args.includes('--debug');
  const profile = debug ? 'debug' : 'release';
  const apk = args.includes('--apk');
  const simulator = args.includes('--no-sign');
  const ext = os === 'android' ? (apk ? '.apk' : '.aab') : (simulator ? '.app' : '.ipa');
  // Xcode also leaves .apps in archives. Only collect the CLI's export for
  // the requested architecture, never the contents of the build tree.
  const iosArch = args.includes('x86_64') ? 'x86_64' : simulator ? 'arm64-sim' : 'arm64';
  const root = os === 'android'
    ? path.join(project, 'app', 'build', 'outputs', ...(apk
      ? ['apk', 'universal', profile] : ['bundle', debug ? 'universalDebug' : 'universalRelease']))
    : path.join(project, 'build', iosArch);
  const files = await fs.readdir(root, { withFileTypes: true });
  const matches = files.filter(entry => entry.name.endsWith(ext) &&
    (ext === '.app' ? entry.isDirectory() : entry.isFile()));
  if (matches.length !== 1) throw new Error(`Expected one Tauri ${ext} in ${root}, found ${matches.length}.`);
  return [await copyArtifact(path.join(root, matches[0].name), outputDir)];
}

module.exports = { collectArtifacts, collectMobileArtifacts };
