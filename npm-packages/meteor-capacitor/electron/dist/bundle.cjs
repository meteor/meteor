const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parse, parseFragment, serialize } = require('parse5');

const bridgePath = '__meteor_desktop/bridge.js';
const compatibilityPath = '/meteor-electron-compatibility.json';

function runtimeConfig(html) {
  const match = html.match(/__meteor_runtime_config__\s*=\s*JSON\.parse\(decodeURIComponent\(("([^"\\]|\\.)*")\)\)/);
  if (!match) throw new Error('Missing Meteor runtime configuration in desktop index.');
  return JSON.parse(decodeURIComponent(JSON.parse(match[1])));
}

function backendUrl(value) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS Meteor server (HTTP is supported on loopback for local testing).');
  }
  return url;
}

function assetPath(url) {
  const pathname = url.split('?')[0].replace(/^\/__cordova\//, '/');
  if (!pathname.startsWith('/')) throw new Error('Expected a local Meteor asset URL.');
  const parts = pathname.slice(1).split('/').map(decodeURIComponent);
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\/:?#\0]/.test(part)) ||
      parts[0] === '__meteor_desktop' || (parts.length === 1 && parts[0] === 'index.html')) {
    throw new Error('Invalid Meteor asset pathname.');
  }
  return parts.join('/');
}

function compatibility(program) {
  const item = program.manifest.find(item => item.where === 'client' &&
    item.url?.split('?')[0].replace(/^\/__cordova\//, '/') === compatibilityPath);
  if (!/^[a-f0-9]{40}$/.test(item?.hash || '')) throw new Error('Missing Electron native compatibility marker.');
  return item.hash;
}

// Preserve document order and application CSP. Move executable inline scripts
// to local assets so neither startup nor a downloaded update requires unsafe-inline.
function writeDesktopIndex(directory, html, prefix = '') {
  const doc = parse(html);
  const output = path.join(directory, '__meteor_desktop');
  fs.mkdirSync(output, { recursive: true });
  function visit(parent) {
    for (const node of [...(parent.childNodes || [])]) {
      const attr = name => node.attrs?.find(attr => attr.name === name);
      if (node.tagName === 'meta' && attr('http-equiv')?.value.toLowerCase() === 'content-security-policy' &&
          attr('content')?.value === "default-src * android-webview-video-poster: gap: data: blob: 'unsafe-inline' 'unsafe-eval' ws: wss:;") {
        parent.childNodes.splice(parent.childNodes.indexOf(node), 1);
        continue;
      }
      for (const name of ['src', 'href']) {
        const value = attr(name);
        if (value) {
          for (const base of [`${prefix}/__cordova/`, '/__cordova/']) {
            if (value.value.startsWith(base)) value.value = '/' + value.value.slice(base.length);
          }
        }
      }
      if (node.tagName === 'script' && !attr('src') &&
          /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/i.test(attr('type')?.value || '')) {
        const code = node.childNodes.map(child => child.value || '').join('');
        const filename = `${createHash('sha256').update(code).digest('hex')}.js`;
        fs.writeFileSync(path.join(output, filename), code);
        node.attrs.push({ name: 'src', value: `/__meteor_desktop/${filename}` });
        node.childNodes = [];
      }
      visit(node);
      if (node.tagName === 'head') {
        node.childNodes.unshift(...parseFragment(`<script src="/${bridgePath}"></script>`).childNodes);
      }
    }
  }
  visit(doc);
  fs.writeFileSync(path.join(directory, 'index.html'), serialize(doc));
}

module.exports = { assetPath, backendUrl, bridgePath, compatibility, runtimeConfig, writeDesktopIndex };
