import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { arch, desktopProgram } from './program';

Meteor.isTauri = false;
let cached;
async function updateManifest(program) {
  const directory = path.resolve(__meteor_bootstrap__.serverDir, '..', arch);
  const manifest = await desktopProgram({ program, directory, appId: __meteor_runtime_config__.appId,
    settings: Meteor.settings.public, serverUrl: Meteor.absoluteUrl(), production: Meteor.isProduction });
  // Meteor's manifest hash identifies an Isobuild resource. Hash the bytes
  // actually served, which can include a rewritten sourceMappingURL.
  manifest.manifest = [];
  for (const entry of program.manifest) {
    if (entry.where !== 'client' || !entry.url) continue;
    const bytes = await fs.readFile(path.join(directory, entry.path));
    manifest.manifest.push({ path: entry.path, url: entry.url, type: entry.type, where: 'client',
      digest: createHash('sha256').update(bytes).digest('hex') });
  }
  return JSON.stringify(manifest);
}

WebApp.handlers.use('/__tauri/manifest.json', async (req, res, next) => {
  if (req.method !== 'GET') return next();
  const program = WebApp.clientPrograms[arch];
  if (!program) return res.status(404).end();
  try {
    if (cached?.program !== program) cached = { program, json: updateManifest(program) };
    const json = await cached.json;
    res.set('Cache-Control', 'no-store').type('json').send(json);
  } catch (error) {
    if (cached?.program === program) cached = null;
    next(error);
  }
});
