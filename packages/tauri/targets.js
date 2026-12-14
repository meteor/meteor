const desktop = ['tauri-macos', 'tauri-windows', 'tauri-linux'];
const mobile = ['tauri-android', 'tauri-ios'];

export function selectTargets({ command, options, nativeTargets, platforms, host }) {
  if (options['server-only'] || options._bundleOnly) return [];
  let names;
  if (command === 'run') {
    names = nativeTargets.filter(t => t.provider === 'tauri').map(t => t.name);
  } else if (command === 'add-platform') {
    names = options.args;
  } else if (command === 'build') {
    names = options.platforms ? options.platforms.split(',') : platforms;
  } else {
    return [];
  }
  const targets = [...new Set(names.filter(p => desktop.includes(p) || mobile.includes(p)))];
  if (command === 'run' && targets.length > 1) {
    throw new Error('Run one Tauri target at a time. Capacitor targets can run alongside it.');
  }
  if (command === 'build' && !options.platforms && targets.length > 1 && targets.some(isMobile)) {
    throw new Error('Select the desired Tauri build with --platforms, for example --platforms=tauri-android.');
  }
  return targets.filter(p => {
    if (p === 'tauri-ios' && host !== 'tauri-macos') throw new Error('Tauri iOS requires macOS and Xcode.');
    if (command === 'add-platform' || isMobile(p) || p === host) return true;
    if (command === 'build' && !options.platforms && targets.includes(host)) return false;
    throw new Error('Build or run the selected Tauri desktop target on its native OS.');
  });
}

export function isMobile(target) {
  return mobile.includes(target);
}

export function resolveServerUrl({ platform, command, options, port, env = process.env }) {
  // The Android emulator has its own loopback; the iOS simulator shares the host's.
  const android = platform === 'tauri-android';
  const server = options['mobile-server'] || options.server || env.MOBILE_ROOT_URL || env.ROOT_URL ||
    (command === 'run' && `http://${android ? '10.0.2.2' : '127.0.0.1'}:${port}`);
  if (!server) throw new Error('Supply --server=https://your-backend for a Tauri build.');
  const url = new URL(server.includes('://') ? server : 'http://' + server);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The Tauri server URL must be an HTTP(S) backend URL.');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const debugEmulator = android && options.debug && url.hostname === '10.0.2.2';
  if (command === 'build' && url.protocol === 'http:' && !loopback && !debugEmulator) {
    throw new Error('Use HTTPS for Tauri updates outside localhost.');
  }
  return url.href;
}
