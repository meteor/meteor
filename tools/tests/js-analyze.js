import selftest from '../tool-testing/selftest.js';
import {
  findAssignedGlobals,
  usesModuleOnlySyntax,
} from '../isobuild/js-analyze.js';

selftest.define('findAssignedGlobals', () => {
  function run(source, expected) {
    selftest.expectEqual(findAssignedGlobals(source), expected);
  };

  run('x', {});
  run('x + y', {});
  run('x = y', {x: true});
  run('var x; x = y', {});
  run('var y; x = y', {x: true});
  run('var x,y; x = y', {});
  run('for (x in y);', {x: true});
  run('for (var x in y);', {});
  // Update operators cause ReferenceError if the left-hand is not defined.
  run('x++', {});
  run('x += 5', {x: true});
  run('var x = y', {});
  run('a.b[c.d]', {});
  run('foo.bar[baz][c.d].z = 3', {});
  run('foo.bar(baz)[c.d].z = 3', {});
  run('var x = y.z; x.a = y; z.b;', {});
  run('Foo.Bar', {});
  run('Foo.Bar = 3', {});
  run(
    '(function (a, d) { var b = a, c; return f(a.z, b.z, c.z, d.z, e.z); })()',
    {});
  // catch clause declares a name
  run('try { Foo } catch (e) { e = 5 }', {});
  run('try { Foo } catch (e) { Foo }', {});
  run('try { Foo } catch (Foo) { Foo }', {});
  run('try { e } catch (Foo) { Foo }', {});
  run('var x = function y () { return String(y); }', {});
  run('a[b=c] = d', {b: true});
  run('a.a.a[b.b.b=c.c.c] = d.d.d', {});
  // esprima ignores parentheses
  run('((((x)))) = 5', {x: true});
  // esprima ignores comments
  run('x /* foo */ = 5', {x: true});

  // Without ignoreEval, this thinks J is global.
  run('function x(){var J;J=3;eval("foo");}', {});

  let threw = true;
  try {
    findAssignedGlobals("x = ");
    threw = false;
  } catch (e) {
    selftest.expectTrue(e.$ParseError);
  }
  selftest.expectTrue(threw);
});

selftest.define('usesModuleOnlySyntax', async () => {
  // expectEqual is async, so each check must be awaited.
  async function run(source, expected) {
    await selftest.expectEqual(
      { source, result: usesModuleOnlySyntax(source) },
      { source, result: expected },
    );
  }

  // import.meta
  await run('export const url = import.meta.url;', true);
  await run('export const meta = { import: 1 }.meta;', false);

  // Top-level lexical bindings named like module wrapper parameters.
  await run('const __dirname = "/tmp";', true);
  await run('let require = null;', true);
  await run('class module {}', true);
  await run('import module from "node:module";', true);
  await run('import * as require from "./x.js";', true);
  await run('import { require } from "./x.js";', true);
  await run('import { exports as require } from "./x.js";', true);
  await run('export const __filename = "x";', true);
  // Not the first binding of the declaration.
  await run('const a = 0, __dirname = "/tmp"; export { __dirname };', true);
  // Destructuring patterns, defaults, and rest elements.
  await run('const { __dirname } = paths;', true);
  await run('const { a: { b: module } } = x;', true);
  await run('const [, require] = x;', true);
  await run('const { a = 1, ...exports } = x;', true);
  await run('const [__filename = "x"] = x;', true);
  await run('const ordinary = "const require"; const { __dirname } = paths;', true);

  // Not bindings, or not top-level lexical bindings.
  await run('const { module: m } = x;', false);
  await run('import { module as m } from "./x.js";', false);
  await run('var __dirname = "/tmp";', false);
  await run('function f() { const module = {}; }', false);
  await run('{ const require = 1; }', false);
  await run('const x = y.module; export { x };', false);
  await run('export default 1;', false);
});
