const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { assetPath, backendUrl, bridgePath, compatibility, runtimeConfig, writeDesktopIndex } = require('./bundle.cjs');

const digest = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex');
const maxBundle = 256 * 1024 * 1024;
const maxDocument = 8 * 1024 * 1024;

async function download(url, limit, asset) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok || !response.body) throw new Error(`Update server returned HTTP ${response.status}.`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('Desktop update exceeds its size limit.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, length);
  // The manifest hash is a build/cache identifier. SRI describes the bytes.
  if (asset && (length !== asset.size || createHash('sha512').update(bytes).digest('base64') !== asset.sri)) {
    throw new Error(`Desktop update asset failed integrity check: ${asset.url}`);
  }
  return bytes;
}

class DesktopUpdater {
  constructor({ bundledDir, directory, metadata, services, notify, startupTimeout = 30000 }) {
    Object.assign(this, { bundledDir, directory, metadata, services, notify, startupTimeout });
    this.stateFile = path.join(directory, 'state.json');
    this.base = backendUrl(metadata.rootUrl);
    this.base.pathname = this.base.pathname.replace(/\/?$/, '/__cordova/');
    this.binary = digest('sha256', JSON.stringify(metadata));
  }

  folder(version) {
    return version ? path.join(this.directory, digest('sha256', version)) : this.bundledDir;
  }

  save(changes) {
    const next = { ...this.state, ...changes };
    const temp = this.stateFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, this.stateFile);
    this.state = next;
  }

  start() {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    let saved;
    try { saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    this.state = { binary: this.binary, current: null, good: null, pending: null, testing: false, failed: [] };
    if (saved?.binary === this.binary) this.state = saved;
    else this.save({}); // Replace the previous binary's selection before removing its cached files.
    if (this.state.testing) this.rollback();
    if (!fs.existsSync(path.join(this.folder(this.state.current), 'index.html'))) {
      this.save({ current: null, good: null, testing: false });
    }
    if (this.state.current) this.services.bundles.setActiveBundle(this.folder(this.state.current));
    if (this.state.pending && fs.existsSync(path.join(this.folder(this.state.pending), 'index.html'))) {
      this.notify('updateAvailable', { version: this.state.pending }, { retain: true });
    } else if (this.state.pending) this.save({ pending: null });
    this.clean();
  }

  clean() {
    const keep = new Set([this.state.good, this.state.current, this.state.pending].filter(Boolean).map(v => this.folder(v)));
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^([a-f0-9]{64}|download-[\da-f-]+)$/.test(entry.name)) continue;
      const location = path.join(this.directory, entry.name);
      if (!keep.has(location)) fs.rmSync(location, { recursive: true, force: true });
    }
  }

  async check() {
    if (!this.downloading) {
      this.downloading = this.prepare().finally(() => { this.downloading = null; });
    }
    return this.downloading;
  }

  async prepare() {
    if (this.state.testing) return;
    const data = await download(new URL('manifest.json', this.base), maxDocument);
    const manifest = JSON.parse(data);
    const version = manifest.version;
    if (manifest.format !== 'web-program-pre1' || !Array.isArray(manifest.manifest) ||
        typeof version !== 'string' || !version || version.length > 256 ||
        compatibility(manifest) !== this.metadata.compatibility) {
      throw new Error('Incompatible Electron application update.');
    }
    if (this.state.failed.includes(version) || version === (this.state.current || this.metadata.version)) return;
    if (version === this.state.pending) {
      this.notify('updateAvailable', { version });
      return;
    }
    const staging = path.join(this.directory, `download-${randomUUID()}`);
    fs.mkdirSync(staging, { mode: 0o700 });
    try {
      const html = (await download(this.base, maxDocument)).toString('utf8');
      const config = runtimeConfig(html);
      if (config.appId !== this.metadata.appId || config.autoupdate?.versions?.['web.cordova']?.version !== version ||
          backendUrl(config.ROOT_URL).href !== backendUrl(this.metadata.rootUrl).href ||
          backendUrl(config.DDP_DEFAULT_CONNECTION_URL || config.ROOT_URL).href !== backendUrl(this.metadata.ddpUrl).href) {
        throw new Error('Desktop update belongs to a different application, server, or version.');
      }
      let remaining = maxBundle;
      const files = new Map();
      for (const item of manifest.manifest) {
        if (item.where !== 'client') continue;
        const relative = assetPath(item.url);
        if (!/^[a-f0-9]{40}$/.test(item.hash) || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > remaining) {
          throw new Error('Invalid Meteor asset size or hash.');
        }
        if (files.has(relative)) {
          if (files.get(relative) !== item.hash) throw new Error('Conflicting Meteor asset URLs.');
          continue;
        }
        files.set(relative, item.hash);
        const url = new URL(relative.split('/').map(encodeURIComponent).join('/'), this.base);
        url.searchParams.set('meteor_dont_serve_index', 'true');
        const bytes = await download(url, item.size, item);
        const dest = path.join(staging, relative);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes, { flag: 'wx' });
        remaining -= bytes.length;
      }
      writeDesktopIndex(staging, html, config.ROOT_URL_PATH_PREFIX);
      fs.copyFileSync(path.join(this.bundledDir, bridgePath), path.join(staging, bridgePath));
      fs.copyFileSync(path.join(this.bundledDir, 'cordova.js'), path.join(staging, 'cordova.js'));
      const dest = this.folder(version);
      if (!fs.existsSync(dest)) fs.renameSync(staging, dest);
      this.save({ pending: version });
      this.notify('updateAvailable', { version }, { retain: true });
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  activate() {
    const version = this.state.pending;
    if (!version || this.state.testing) return false;
    this.save({ current: version, pending: null, testing: true });
    try {
      this.services.bundles.setActiveBundle(this.folder(version));
      this.timer = setTimeout(() => this.rollback(), this.startupTimeout);
      this.timer.unref();
      return true;
    } catch (error) {
      this.rollback();
      throw error;
    }
  }

  confirm() {
    if (!this.state.testing) return;
    clearTimeout(this.timer);
    this.save({ good: this.state.current, testing: false });
    if (!this.downloading) this.clean();
  }

  rollback() {
    clearTimeout(this.timer);
    const good = this.state.good;
    const restore = good && fs.existsSync(path.join(this.folder(good), 'index.html')) ? good : null;
    this.save({ current: restore, good: restore, pending: null, testing: false,
      failed: [...this.state.failed.slice(-15), this.state.current] });
    this.services.bundles.setActiveBundle(restore ? this.folder(restore) : null);
    this.notify('error', { message: 'Desktop update did not confirm startup; restored the previous bundle.' });
  }
}

module.exports = { DesktopUpdater };
