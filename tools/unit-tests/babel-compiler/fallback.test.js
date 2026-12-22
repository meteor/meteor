const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const swc = require('@swc/core');

const filename = path.resolve(__dirname, '../../../packages/babel-compiler/babel-compiler.js');
const script = new vm.Script(fs.readFileSync(filename, 'utf8'), { filename });

// Use the real SWC and package dispatch. Control the Reify boundary so a
// transform can throw the same diagnostic as a parser.
function setup({ modern = { transpiler: true }, legacy = false } = {}) {
  const parse = jest.fn();
  const compile = jest.fn((code, options) => {
    options.parse(code);
    return { code };
  });
  if (!legacy) compile.acceptsAcornFallback = true;
  const babel = jest.fn(() => ({ code: 'babel output', map: {} }));
  const dependencies = {
    json5: JSON,
    '@meteorjs/swc-core': swc,
    '@meteorjs/reify/package.json': { version: '0.25.4' },
    '@meteorjs/reify/lib/compiler': { compile },
    '@meteorjs/reify/lib/parsers/acorn': { parse },
  };
  const context = {
    process, SyntaxError,
    Plugin: { getMeteorConfig: () => ({ modern }) },
    Npm: { require: name => dependencies[name] || require(name) },
    Meteor: { isFibersDisabled: true },
    Babel: { getDefaultOptions: () => ({}), compile: babel },
  };
  script.runInNewContext(context);
  const compiler = new context.BabelCompiler();
  const error = jest.fn();
  const run = (source, overrides) => compiler.processOneFileForTarget({
    getSourceHash: () => source,
    getPackageName: () => 'example',
    getPathInPackage: () => 'main.js',
    getFileOptions: () => ({}),
    getArch: () => 'os.linux.x86_64',
    error,
    ...overrides,
  }, source);
  return { run, error, parse, compile, babel, dependencies };
}

const source = 'export const x = 1;';
const syntax = Object.assign(new SyntaxError('unexpected token'), { pos: 1 });

test('switching the native option keeps SWC active and selects its own cache', () => {
  const modern = { transpiler: true, rustReify: true };
  const { run, compile, babel } = setup({ modern });
  compile.mockImplementation((code, options) => ({ code: options.native ? 'native' : 'js' }));
  expect(run(source).data).toBe('native');
  modern.rustReify = false;
  expect(run(source).data).toBe('js');
  modern.rustReify = true;
  expect(run(source).data).toBe('native');
  expect(compile).toHaveBeenCalledTimes(2);
  expect(babel).not.toHaveBeenCalled();
});

test('only unsupported syntax at either parser selects Babel', () => {
  const { run, compile, parse, error } = setup();
  expect(run('function f() { import x from "x"; return x; }').data).toBe('babel output');
  compile.mockImplementationOnce((code, options) => {
    return options.onAcornSyntaxError(code, syntax);
  });
  expect(run(source).data).toBe('babel output');
  expect(compile.mock.lastCall[1].parse).toBe(parse);
  expect(error).not.toHaveBeenCalled();
});

test('older Reify still gets a parser-only fallback', () => {
  const { run, parse, error, babel } = setup({ legacy: true });
  const fault = new Error('read failed');
  parse.mockImplementationOnce(() => { throw fault; });
  expect(run(source)).toBeNull();
  expect(error.mock.lastCall[0]).toBe(fault);
  parse.mockImplementationOnce(() => { throw syntax; });
  expect(run(source).data).toBe('babel output');
  expect(babel).toHaveBeenCalledTimes(1);
});

test('compiler failures publish nothing and leave the same input retryable', () => {
  const { run, compile, babel, error } = setup();
  for (const fault of [syntax, new Error('Reify native shadow mismatch')]) {
    compile.mockImplementationOnce(() => { throw fault; });
    expect(run(source)).toBeNull();
    expect(error.mock.lastCall[0]).toBe(fault);
  }
  expect(run(source).data).toContain('export const x');
  expect(babel).not.toHaveBeenCalled();
});

test('an explicitly selected Babel compiler runs once even on failure', () => {
  const { run, babel, error } = setup({ modern: { transpiler: false } });
  const fault = new Error('plugin failed');
  babel.mockImplementationOnce(() => { throw fault; });
  expect(run(source)).toBeNull();
  expect(error.mock.lastCall[0]).toBe(fault);
  expect(babel).toHaveBeenCalledTimes(1);
});

test('a native plugin failure is not an unsupported syntax diagnostic', () => {
  const { run, babel, error, dependencies } = setup();
  const fault = Object.assign(new Error('failed to load wasm plugin'), { code: 'GenericFailure' });
  dependencies['@meteorjs/swc-core'] = { transformSync() { throw fault; } };
  expect(run(source)).toBeNull();
  expect(error.mock.lastCall[0]).toBe(fault);
  expect(babel).not.toHaveBeenCalled();
});

test('a syntax fallback cannot hide a new compilation for different generated JS or TLA', () => {
  const { run, compile, babel } = setup();
  const input = { getSourceHash: () => 'same', supportsTopLevelAwait: false };
  expect(run('function f() { import x from "x"; return x; }', input).data).toBe('babel output');
  expect(run(source, input).data).toContain('export const x');
  compile.mockImplementationOnce((code, opts) => ({ code: opts.topLevelAwait ? 'wrapped' : code }));
  expect(run(source, { ...input, supportsTopLevelAwait: true }).data).toBe('wrapped');
  expect(babel).toHaveBeenCalledTimes(1);
});
