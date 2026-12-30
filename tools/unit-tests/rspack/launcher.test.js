const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let appDir;
let development;
jest.mock('meteor/tools-core/lib/meteor', () => ({
  getMeteorAppDir: () => appDir,
  isMeteorAppDevelopment: () => development,
  isMeteorAppRun: () => true,
  isMeteorAppNative: () => false,
}), { virtual: true });
jest.mock('meteor/tools-core/lib/npm', () => ({
  getNpxCommand: args => ({ command: 'npx', args }),
  getNodeBinEnv: () => ({ PATH: process.env.PATH }),
}), { virtual: true });
jest.mock('meteor/tools-core/lib/process', () => ({}), { virtual: true });
jest.mock('meteor/tools-core/lib/log', () => ({}), { virtual: true });
jest.mock('meteor/tools-core/lib/global-state', () => ({}), { virtual: true });
jest.mock('../../../packages/tools-core/lib/meteor', () => ({}));
jest.mock('../../../packages/rspack/lib/constants', () => ({}));
jest.mock('../../../packages/rspack/lib/build-context', () => ({}));
jest.mock('../../../packages/rspack/lib/logging', () => ({}));

const {
  getRspackCliCommand,
  shouldBypassRspackNpx,
} = require('../../../packages/rspack/lib/processes');

test('Windows arguments containing spaces still bypass the wrapper', () => {
  expect(shouldBypassRspackNpx(['--config', 'C:\\my app\\config.js'], 'win32')).toBe(true);
  expect(shouldBypassRspackNpx(['build', '--watch'], 'win32')).toBe(false);
});

// Windows installs command shims rather than POSIX executable links.
if (process.platform !== 'win32') {
  // The unconfigured control must not inherit the developer's npm settings.
  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      PATH: process.env.PATH,
      npm_config_userconfig: '/dev/null',
      NPM_CONFIG_GLOBALCONFIG: '/dev/null',
    });
  });
  afterEach(() => jest.restoreAllMocks());

  test.each(['project', 'workspace', 'user', 'global', 'environment'])(
    'keeps npm in charge of %s node-options even when direct launch is requested',
    source => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-config-'));
      try {
        appDir = path.join(root, 'app');
        development = true;
        process.env.METEOR_RSPACK_DIRECT = '1';
        process.env.npm_config_userconfig = path.join(root, 'user.npmrc');
        process.env.NPM_CONFIG_GLOBALCONFIG = path.join(root, 'global.npmrc');
        const modules = path.join(appDir, 'node_modules');
        const cli = path.join(modules, '@rspack', 'cli');
        const script = path.join(cli, 'bin', 'rspack.js');
        fs.mkdirSync(path.dirname(script), { recursive: true });
        fs.mkdirSync(path.join(modules, '.bin'));
        fs.writeFileSync(path.join(cli, 'package.json'), JSON.stringify({
          name: '@rspack/cli', bin: { rspack: './bin/rspack.js' },
        }));
        fs.writeFileSync(script, '#!/usr/bin/env node\n', { mode: 0o755 });
        fs.symlinkSync(script, path.join(modules, '.bin', 'rspack'));
        const configs = {
          project: path.join(appDir, '.npmrc'),
          workspace: path.join(root, '.npmrc'),
          user: process.env.npm_config_userconfig,
          global: process.env.NPM_CONFIG_GLOBALCONFIG,
        };
        if (source === 'workspace') {
          fs.writeFileSync(path.join(root, 'package.json'), '{"workspaces":["app"]}');
        }
        fs.writeFileSync(configs.project, 'fund=false\n');
        const args = ['build', '--watch'];
        expect(getRspackCliCommand(args).command).toBe(process.execPath);

        const options = '--max-old-space-size=3072 --require=./preload.cjs';
        if (source === 'environment') {
          process.env.NPM_CONFIG_NODE_OPTIONS = options;
        } else {
          fs.writeFileSync(configs[source], `node-options = "${options}"\n`);
        }
        expect(getRspackCliCommand(args)).toEqual({ command: 'npx', args: ['rspack', ...args] });
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test('only opt-in dev runs use the matching local CLI and its sibling binaries', () => {
    const saved = process.env.METEOR_RSPACK_DIRECT;
    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack app '));
    const modules = path.join(appDir, 'node_modules');
    const cli = path.join(modules, '@rspack', 'cli');
    const script = path.join(cli, 'bin', 'rspack.js');
    const bin = path.join(modules, '.bin');
    const link = path.join(bin, 'rspack');
    const args = ['serve', '--config', path.join(appDir, 'rspack.config.js')];
    const fallback = () => expect(getRspackCliCommand(args)).toEqual({
      command: 'npx', args: ['rspack', ...args],
    });

    try {
      fs.mkdirSync(path.dirname(script), { recursive: true });
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(cli, 'package.json'), JSON.stringify({
        name: '@rspack/cli', bin: { rspack: './bin/rspack.js' },
      }));
      fs.writeFileSync(script, `#!/usr/bin/env node
        const out = require('child_process').execFileSync('sibling', process.argv.slice(2));
        process.stdout.write(out);
      `, { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'sibling'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      development = true;
      process.env.METEOR_RSPACK_DIRECT = '1';
      fallback(); // A package alone does not establish which binary npx runs.
      fs.symlinkSync('sibling', link);
      fallback();
      fs.unlinkSync(link);
      fs.symlinkSync(script, link);
      const launch = getRspackCliCommand(args);
      expect(launch.command).toBe(process.execPath);
      expect(execFileSync(launch.command, launch.args, {
        cwd: appDir, env: launch.env, encoding: 'utf8',
      })).toBe(args.join('\n') + '\n');
      development = false;
      fallback();
      development = true;
      delete process.env.METEOR_RSPACK_DIRECT;
      fallback();
    } finally {
      if (saved === undefined) delete process.env.METEOR_RSPACK_DIRECT;
      else process.env.METEOR_RSPACK_DIRECT = saved;
      fs.rmSync(appDir, { recursive: true, force: true });
    }
  });
}
