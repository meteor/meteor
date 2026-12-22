const fs = require('fs');
const path = require('path');
const { createHash } = require("crypto");
const Module = module.constructor;

module.exports = function enable ({ cachePath, createLoader = true, wrapCompiler, native = true } = {}) {
  let cacheEnabled = !!cachePath;
  let cacheEntries = Object.create(null);

  if (cachePath) {
    try {
      fs.readdirSync(cachePath).forEach(name => {
        cacheEntries[name] = true;
      });
    } catch (e) {
      if (e.code === 'ENOENT') {
        fs.mkdirSync(cachePath);
      } else {
        cacheEnabled = false;
      }
    }
  }

  const Mp = Module.prototype;

  Mp.resolve = function (id) {
    return Module._resolveFilename(id, this);
  };

  // Enable the module.{watch,export,...} runtime API needed by Reify.
  require("@meteorjs/reify/lib/runtime").enable(Mp);

  const moduleLoad = Mp.load;
  Mp.load = function (filename) {
    const result = moduleLoad.apply(this, arguments);
    if (typeof this.runSetters === "function") {
      // Make sure we call module.runSetters (or module.runModuleSetters, a
      // legacy synonym) whenever a module finishes loading.
      this.runSetters();
    }
    return result;
  };

  const resolved = Promise.resolve();
  Mp.dynamicImport = function (id) {
    return resolved.then(() => require(id));
  };

  const reify = createReifyCompiler();

  function compileContent (content, useNative = native) {
    const { code, identical } = reify.compile(content, {
      native: useNative,
      generateLetDeclarations: false,
      ast: false,
    });
    return { content: identical ? content : code, identical };
  }

  // The tool can cache unchanged inputs without replacing Node's file loader.
  const compile = wrapCompiler
    ? wrapCompiler(compileContent, reify.cacheKey)
    : content => compileContent(content);
  const _compile = Mp._compile;
  Mp._compile = function (content, filename, options) {
    // When cache is enabled, the file has already been compiled
    if (!options || !options.compiledWithReify) {
      content = compile(content, filename).content;
    }

    return _compile.call(this, content, filename);
  };

  if (cacheEnabled) {
    const jsExt = Module._extensions.js;
    Module._extensions['.js'] = function (module, filename) {
      let stat = fs.statSync(filename);
      let baseKey = createHash("sha1")
        .update(`${reify.cacheKey}\0${native}\0${filename}\0${stat.mtimeMs}\0${stat.ino}\0${stat.size}\0`)
        .digest('hex');

      // When files don't use import/export, there is no reason to store
      // an identical copy of the file in the cache. Instead, it stores an empty
      // file with a different suffix to indicate the original file should be used
      let identicalKey = baseKey + '-identical.json';
      let key = baseKey + '.json';

      let content;
      if (cacheEntries[key]) {
        content = fs.readFileSync(path.join(cachePath, key), 'utf8');
      } else if (cacheEntries[identicalKey]) {
        content = fs.readFileSync(filename, 'utf8');
      } else {
        let origContent = fs.readFileSync(filename, 'utf8');
        let result = compileContent(origContent);
        content = result.content;

        if (result.identical) {
          writeFileLater(identicalKey, '');
        } else {
          writeFileLater(key, content);
        }
      }

      return module._compile(content, filename, { compiledWithReify: true });
    }
  }

  let immediateTimer = null;
  let pendingWrites = Object.create(null);
  function writeFileLater(key, content) {
    pendingWrites[key] = content;
    if (immediateTimer !== null) {
      return;
    }

    immediateTimer = setImmediate(() => {
      immediateTimer = null;
      Object.keys(pendingWrites).forEach(key => {
        try {
          let targetPath = path.resolve(cachePath, key);
          let tempPath = targetPath + '.tmp';
          fs.writeFileSync(tempPath, pendingWrites[key]);
          fs.renameSync(tempPath, targetPath);
        } catch (err) {
        }
      });

      pendingWrites = Object.create(null);
    });
  }
}

// This file also ships in server bundles. The import scanner uses the same
// parser policy without installing any Node hooks.
function createReifyCompiler() {
  const { compile } = require("@meteorjs/reify/lib/compiler");
  const acorn = require("@meteorjs/reify/lib/parsers/acorn");
  const babel = require("@meteorjs/reify/lib/parsers/babel");
  const { version } = require("@meteorjs/reify/package.json");

  // Older releases have no syntax callback. Catch only the parser itself,
  // never a compiler failure (which can also be a SyntaxError).
  function parseLegacy(source) {
    try {
      return acorn.parse(source);
    } catch (error) {
      if (!(error instanceof SyntaxError) || !Number.isInteger(error.pos)) throw error;
      return babel.parse(source);
    }
  }

  const parse = compile.acceptsAcornFallback ? acorn.parse : parseLegacy;
  return {
    cacheKey: JSON.stringify([
      "reify-2", version, acorn.version, babel.version,
      process.env.REIFY_ENGINE, process.env.REIFY_TLA === "true",
    ]),
    compile(source, options) {
      // Object spread would inject a Babel helper import before this file
      // has installed module.link in the compiled server bootstrap.
      return compile(source, Object.assign({}, options, {
        parse,
        onAcornSyntaxError: babel.parse,
      }));
    },
  };
}

module.exports.createReifyCompiler = createReifyCompiler;
