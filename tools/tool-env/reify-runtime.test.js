const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

// Install the real hooks on an isolated Module prototype.
function setup(legacy = false) {
  const evaluate = jest.fn();
  class Module {
    _compile(content) { evaluate(content); }
  }
  const parse = jest.fn();
  const babel = jest.fn();
  const compile = jest.fn((text, options) => {
    options.parse(text);
    return { code: "transformed", identical: false };
  });
  if (!legacy) compile.acceptsAcornFallback = true;
  const dependencies = {
    "@meteorjs/reify/lib/runtime": { enable() {} },
    "@meteorjs/reify/lib/compiler": { compile },
    "@meteorjs/reify/lib/parsers/acorn": { parse },
    "@meteorjs/reify/lib/parsers/babel": { parse: babel },
    "@meteorjs/reify/package.json": { version: "0.25.4" },
  };
  const module = new Module();
  const filename = path.join(__dirname, "../static-assets/server/runtime.js");
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, process, SyntaxError, require: id => dependencies[id] || require(id),
  }, { filename });
  module.exports();
  const run = () => module._compile("export const x = 1;", "test.js");
  return { run, compile, evaluate, parse, babel };
}

test("a compiler error cannot cause module evaluation or a second compilation", () => {
  const { run, compile, evaluate, babel } = setup();
  const fault = Object.assign(new SyntaxError("transform failed"), { pos: 1 });
  compile.mockImplementationOnce(() => { throw fault; });
  expect(run).toThrow(fault);
  expect(evaluate).not.toHaveBeenCalled();
  expect(babel).not.toHaveBeenCalled();
  run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(evaluate).toHaveBeenCalledWith("transformed");
});

test("older Reify retries only parsing, never the surrounding transform", () => {
  const { run, compile, evaluate, parse, babel } = setup(true);
  parse.mockImplementationOnce(() => {
    throw Object.assign(new SyntaxError("unsupported"), { pos: 1 });
  });
  run();
  expect(compile).toHaveBeenCalledTimes(1);
  expect(babel).toHaveBeenCalledTimes(1);
  expect(evaluate).toHaveBeenCalledTimes(1);
});
