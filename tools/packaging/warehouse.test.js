const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../fs/files', () => {
  const fs = require('fs');
  const path = require('path');
  return {
    convertToStandardPath: p => p,
    usesWarehouse: () => !!process.env.METEOR_WAREHOUSE_DIR,
    pathJoin: path.join,
    exists: fs.existsSync,
    readFile: fs.readFileSync,
    mkdir_p: dir => fs.mkdirSync(dir, { recursive: true }),
    writeFile: fs.writeFileSync,
    symlink: fs.symlinkSync,
    extractTarGz: jest.fn(),
    OfflineError: class OfflineError {},
  };
});

jest.mock('../utils/http-helpers.js', () => ({
  request: jest.fn(async () => ({ response: { statusCode: 404 } })),
  getUrl: jest.fn(),
  getUrlWithResuming: jest.fn(),
}));

const files = require('../fs/files');
const httpHelpers = require('../utils/http-helpers.js');
const warehouse = require('./warehouse');

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

let tmp;
let warehouseDir;
let releasesDir;
let outsideTools;
let originalWarehouseDir;

const manifestPathFor = name => path.join(releasesDir, name + '.release.json');
const toolsRelativeToWarehouse = dir => path.relative(path.join(warehouseDir, 'tools'), dir);
const releaseRelativeToWarehouse = file => path.relative(releasesDir, file);

beforeEach(() => {
  originalWarehouseDir = process.env.METEOR_WAREHOUSE_DIR;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-warehouse-'));
  warehouseDir = path.join(tmp, 'warehouse');
  releasesDir = path.join(warehouseDir, 'releases');
  outsideTools = path.join(tmp, 'outside', 'tools');
  fs.mkdirSync(path.join(warehouseDir, 'tools', 'abc'), { recursive: true });
  fs.mkdirSync(outsideTools, { recursive: true });
  process.env.METEOR_WAREHOUSE_DIR = warehouseDir;
  httpHelpers.request.mockClear();
});

afterEach(() => {
  if (originalWarehouseDir === undefined) {
    delete process.env.METEOR_WAREHOUSE_DIR;
  } else {
    process.env.METEOR_WAREHOUSE_DIR = originalWarehouseDir;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('legacy release in the warehouse', () => {
  test('a release stored in the warehouse is found and loaded', async () => {
    const manifest = { tools: 'abc', packages: {} };
    writeJson(manifestPathFor('v1'), manifest);

    expect(warehouse.realReleaseExistsInWarehouse('v1')).toBe(true);
    await expect(warehouse.ensureReleaseExistsAndReturnManifest('v1', true))
      .resolves.toEqual(manifest);
    expect(warehouse.getToolsDir('abc')).toBe(path.join(warehouseDir, 'tools', 'abc'));
  });

  test.each(['0.8.3', 'METEOR@3.0'])(
    'release %s missing from disk is requested from the warehouse server',
    async name => {
      expect(warehouse.realReleaseExistsInWarehouse(name)).toBe(false);
      await expect(warehouse.ensureReleaseExistsAndReturnManifest(name, true))
        .rejects.toBeInstanceOf(warehouse.NoSuchReleaseError);
      expect(httpHelpers.request).toHaveBeenCalledWith(
        expect.stringContaining('/releases/' + name + '.release.json'));
    });
});

describe('legacy release on the warehouse server', () => {
  const manifest = { tools: 'def', packages: { livedata: '123' } };
  const notices = JSON.stringify([{ release: '0.8.3', notices: ['note'] }]);
  const served = {
    '/tools/def/meteor-tools-def-Linux_x86_64.tar.gz': Buffer.from('tools'),
    '/packages/livedata/123/livedata-123-Linux_x86_64.tar.gz': Buffer.from('livedata'),
    '/releases/0.8.3.notices.json': notices,
  };
  let platform;
  let extracted;

  beforeEach(() => {
    platform = jest.spyOn(warehouse, '_platform').mockReturnValue('Linux_x86_64');
    httpHelpers.request.mockResolvedValueOnce({
      response: { statusCode: 200 },
      body: JSON.stringify(manifest),
    });
    const serve = async options => {
      const { pathname } = new URL(options.url || options);
      if (!(pathname in served)) {
        throw new Error('Not found: ' + pathname);
      }
      return served[pathname];
    };
    httpHelpers.getUrl.mockImplementation(serve);
    httpHelpers.getUrlWithResuming.mockImplementation(serve);

    extracted = new Map();
    files.extractTarGz.mockImplementation(async (tarball, dir) => {
      await new Promise(setImmediate);
      fs.mkdirSync(dir, { recursive: true });
      extracted.set(dir, tarball);
    });
  });

  afterEach(() => {
    platform.mockRestore();
  });

  test('its tools, packages and notices are stored before the release is installed', async () => {
    await expect(warehouse.ensureReleaseExistsAndReturnManifest('0.8.3', true))
      .resolves.toEqual(manifest);

    expect(extracted.get(path.join(warehouseDir, 'tools', 'def')))
      .toEqual(Buffer.from('tools'));
    expect(extracted.get(path.join(warehouseDir, 'packages', 'livedata', '123')))
      .toEqual(Buffer.from('livedata'));
    expect(warehouse.realReleaseExistsInWarehouse('0.8.3')).toBe(true);
    expect(fs.readFileSync(path.join(warehouseDir, 'releases', '0.8.3.notices.json'), 'utf8'))
      .toBe(notices);
  });
});

describe('release names that do not name one warehouse entry', () => {
  test.each([
    ['an empty name', () => ''],
    ['"."', () => '.'],
    ['".."', () => '..'],
    ['a name with a forward slash', () => 'a/b'],
    ['a name with a backslash', () => '..\\x'],
    ['a relative path outside the warehouse', () => releaseRelativeToWarehouse(path.join(tmp, 'outside', 'x'))],
  ])('%s is refused even with a manifest at the path it names', async (_label, nameOf) => {
    const name = nameOf();
    writeJson(manifestPathFor(name), {
      tools: toolsRelativeToWarehouse(outsideTools),
      packages: {},
    });

    expect(warehouse.realReleaseExistsInWarehouse(name)).toBe(false);
    await expect(warehouse.ensureReleaseExistsAndReturnManifest(name, true))
      .rejects.toBeInstanceOf(warehouse.NoSuchReleaseError);
    expect(httpHelpers.request).not.toHaveBeenCalled();
  });

  test('red pill manifest outside the warehouse is not loaded from the server fallback', async () => {
    const name = releaseRelativeToWarehouse(path.join(tmp, 'outside', 'red'));
    writeJson(manifestPathFor(name), {
      tools: toolsRelativeToWarehouse(outsideTools),
      packages: {},
      redPill: true,
    });

    expect(warehouse.realReleaseExistsInWarehouse(name)).toBe(false);
    await expect(warehouse.ensureReleaseExistsAndReturnManifest(name, true))
      .rejects.toBeInstanceOf(warehouse.NoSuchReleaseError);
  });
});

describe('tools versions that do not name one warehouse entry', () => {
  test('a warehouse manifest whose tools escape the warehouse is refused', async () => {
    const tools = toolsRelativeToWarehouse(outsideTools);
    writeJson(manifestPathFor('v2'), { tools, packages: {} });

    await expect(warehouse.ensureReleaseExistsAndReturnManifest('v2', true))
      .rejects.toThrow('Invalid legacy tools version');
    expect(() => warehouse.getToolsDir(tools)).toThrow('Invalid legacy tools version');
  });

  test.each(['', '.', '..', 'a/b', '..\\x'])(
    'getToolsDir(%j) throws',
    version => {
      expect(() => warehouse.getToolsDir(version)).toThrow('Invalid legacy tools version');
    });
});
