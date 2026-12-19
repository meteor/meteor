const fs = require('fs');
const os = require('os');
const path = require('path');
jest.mock('./mergeRulesSplitOverlap.js', () => ({ cleanOmittedPaths: (config) => config }));
jest.mock('./meteorRspackConfigFactory.js', () => ({ mergeMeteorRspackFragments: (config) => config }));

const { loadUserAndOverrideConfig } = require('./meteorRspackConfigHelpers');

describe('Rspack config loading', () => {
  let root;
  let cwd;

  beforeEach(() => {
    cwd = process.cwd();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-config-'));
  });

  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('loads the project config when the app path contains /packages/rspack', async () => {
    const dir = path.join(root, 'packages', 'rspack-demo');
    fs.mkdirSync(dir, { recursive: true });
    const configPath = path.join(dir, 'rspack.config.js');
    fs.writeFileSync(configPath, 'module.exports = { devtool: "eval" };');
    process.chdir(dir);

    const { nextUserConfig } = await loadUserAndOverrideConfig(
      configPath, { isServer: false }, {},
    );

    expect(nextUserConfig).not.toBeNull();
  });
});
