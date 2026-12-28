const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let mockApp;
const mockInstall = jest.fn(async () => true);

jest.mock('meteor/tools-core/lib/npm', () => ({
  ...jest.requireActual('../../../packages/tools-core/lib/npm'),
  installNpmDependency: mockInstall,
}), { virtual: true });
jest.mock('meteor/tools-core/lib/meteor', () => ({
  getMeteorAppDir: () => mockApp,
  isMeteorAppUpdate: () => false,
}), { virtual: true });
jest.mock('meteor/tools-core/lib/global-state', () => ({
  getGlobalState: () => false,
  setGlobalState: jest.fn(),
}), { virtual: true });
jest.mock('meteor/tools-core/lib/log', () => ({
  logProgress: jest.fn(), logInfo: jest.fn(), logSuccess: jest.fn(),
}), { virtual: true });
jest.mock('meteor/tools-core/lib/string', () => ({}), { virtual: true });

const { ensureRspackInstalled } = require('../../../packages/rspack/lib/dependencies');

describe('Meteor 3.4 Rspack adapter upgrades', () => {
  beforeEach(() => {
    mockApp = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-rspack-upgrade-'));
    mockInstall.mockClear();
  });

  afterEach(() => fs.rmSync(mockApp, { recursive: true, force: true }));

  test.each([
    [undefined, undefined, '2.0.2-beta.0'],
    ['2.1.0', '2.1.0', '2.2.1-beta.0'],
    ['2.0.1', '2.0.1', '2.0.2-beta.0'],
    ['^2.0.2-beta.0', '2.2.0', '2.2.1-beta.0'],
    ['2.2.0', '2.2.0', '2.2.1-beta.0'],
    ['2.0.2-beta.0', '2.0.2-beta.0', null],
    ['2.2.1-beta.0', '2.2.1-beta.0', null],
    ['2.2.1', '2.2.1', null],
  ])('manifest %s with %s on disk selects %s', async (declared, installed, target) => {
    const name = '@meteorjs/rspack';
    const dir = path.join(mockApp, 'node_modules', name);
    if (installed) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: installed }));
    }
    fs.writeFileSync(path.join(mockApp, 'package.json'), JSON.stringify({
      devDependencies: { [name]: declared },
    }));

    await ensureRspackInstalled();

    const adapterInstalls = mockInstall.mock.calls.filter(([deps]) =>
      deps.some(dep => dep.startsWith(name + '@'))
    );
    if (target) {
      expect(adapterInstalls).toEqual([
        [[name + '@' + target], expect.objectContaining({ dev: true, exact: true, includeDev: true })],
      ]);
    } else {
      expect(adapterInstalls).toEqual([]);
    }
    const [regularBuildTools, options] = mockInstall.mock.calls.find(([deps]) =>
      deps.some(dep => dep.startsWith('@rspack/core@'))
    );
    expect(regularBuildTools).toContain('@rspack/cli@1.7.1');
    expect(options.exact).toBeFalsy();
  });
});
