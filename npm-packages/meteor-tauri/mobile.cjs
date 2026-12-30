const fs = require('node:fs/promises');
const path = require('node:path');

function mobileArgs(os, command, options, env = process.env) {
  if (command === 'init') return [os, 'init', '--ci', '--skip-targets-install'];
  if (command === 'run') {
    const args = [os, 'dev', '--no-watch', '--no-dev-server', '--no-dev-server-wait'];
    const device = env[`METEOR_TAURI_${os.toUpperCase()}_DEVICE`];
    if (device) args.push(device);
    return args;
  }
  const args = [os, 'build', '--ci'];
  if (options.debug) args.push('--debug');
  const target = env[`METEOR_TAURI_${os.toUpperCase()}_TARGET`];
  if (target) args.push('--target', target);
  if (os === 'android') {
    const kind = options.packageType || (options.debug ? 'apk' : 'bundle');
    if (!['apk', 'bundle'].includes(kind)) throw new Error('Use --packageType=apk or bundle.');
    args.push(kind === 'apk' ? '--apk' : '--aab');
  } else if (target === 'x86_64' || target === 'aarch64-sim') {
    args.push('--no-sign');
  }
  return args;
}

async function ensureMobileProject(appDir, os, init) {
  const dir = path.join(appDir, 'src-tauri', 'gen', os === 'ios' ? 'apple' : 'android');
  const marker = os === 'ios' ? 'project.yml' : 'gradlew';
  const entries = await fs.readdir(dir).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  if (entries.length && !entries.includes(marker)) {
    throw new Error(`Incomplete Tauri project at ${dir}. Finish native setup or move it aside.`);
  }
  if (!entries.length) await init();
  await fs.access(path.join(dir, marker));
  if (os === 'android') {
    // Leave the generated debug policy and app-owned release overrides alone.
    // The release WebView only needs cleartext access to its local asset origin.
    const release = path.join(dir, 'app', 'src', 'release');
    const xml = path.join(release, 'res', 'xml');
    await fs.mkdir(xml, { recursive: true });
    const create = (file, contents) => fs.writeFile(file, contents, { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    await create(path.join(xml, 'meteor_network_security.xml'), `<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>
`);
    await create(path.join(release, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:networkSecurityConfig="@xml/meteor_network_security" />
</manifest>
`);
  }
  return dir;
}

module.exports = { mobileArgs, ensureMobileProject };
