const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  RequireExternalsPlugin,
} = require('../../../npm-packages/meteor-rspack/plugins/RequireExtenalsPlugin');

describe('RequireExternalsPlugin', () => {
  let tempDir;
  let entryPath;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-rspack-externals-'));
    entryPath = path.join(tempDir, 'server-meteor.js');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('prepends the global polyfill to an existing entry', () => {
    const existingEntry = 'require("meteor/meteor");\n';
    fs.writeFileSync(entryPath, existingEntry);

    const plugin = new RequireExternalsPlugin({ filePath: entryPath });
    plugin._ensureGlobalThisModule();

    const output = fs.readFileSync(entryPath, 'utf8');
    expect(output).toMatch(
      /^\/\* Polyfill globalThis\.module, exports & module for legacy \*\//
    );
    expect(output.endsWith(existingEntry)).toBe(true);
  });

  test('keeps the Blaze client bridge last when the driver adds new externals', () => {
    const filePath = path.join(tempDir, 'client-meteor.js');
    const bridge = "import './client-rspack.js';";
    fs.writeFileSync(filePath, `// (function lastImports() {\n${bridge}\n// })\n`);
    const plugin = new RequireExternalsPlugin({
      filePath,
      enableGlobalPolyfill: false,
      lastImports: ['./client-rspack.js'],
    });
    let done;
    plugin.apply({ hooks: { done: { tap(_, callback) { done = callback; } } } });
    const stats = {
      hasErrors: () => false,
      toJson: () => ({ modules: [{ name: 'external "meteor/rstest"' }] }),
    };
    done(stats);
    const entry = fs.readFileSync(filePath, 'utf8');
    expect(entry).toContain("require('meteor/rstest');");
    expect(entry.trimEnd().endsWith(`${bridge}\n// })`)).toBe(true);
    done(stats);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(entry);
  });
});
