import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// npm interprets the path in a file dependency literally, including spaces.
const npmFileSpec = file => decodeURIComponent(pathToFileURL(file).href);

export function stagePackages(source, checkout, workspace, { npm = ['npm'], useLocalPreset = true } = {}) {
  // npm pack picks up uncommitted source edits and uses the package's publish file list.
  function pack(directory, output = workspace) {
    const [result] = JSON.parse(execFileSync(
      npm[0], [...npm.slice(1), 'pack', '--json', '--pack-destination', output], { cwd: directory },
    ));
    return join(output, result.filename);
  }
  const compiler = join(source, 'npm-packages', 'meteor-babel');
  function packWithLocalPreset() {
    const preset = pack(join(source, 'npm-packages', 'babel-preset-meteor'));
    const staging = join(workspace, 'staging');
    mkdirSync(staging);
    const compilerTarball = pack(compiler, staging);
    execFileSync('tar', ['-xzf', basename(compilerTarball)], { cwd: staging });
    const stagedCompiler = join(staging, 'package');
    const packageFile = join(stagedCompiler, 'package.json');
    const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
    assert.ok(pkg.dependencies['babel-preset-meteor'], 'Expected the compiler to depend on babel-preset-meteor');
    pkg.dependencies['babel-preset-meteor'] = npmFileSpec(preset);
    writeFileSync(packageFile, JSON.stringify(pkg, null, 2) + '\n');

    return pack(stagedCompiler);
  }

  const compilerArchive = useLocalPreset ? packWithLocalPreset() : pack(compiler);
  const localVersion = npmFileSpec(compilerArchive);
  const dependency = /^(\s*["']@meteorjs\/babel["']:\s*)(["'])([^"'\r\n]+)\2/gm;
  for (const name of ['scripts/dev-bundle-tool-package.js', 'packages/babel-compiler/package.js']) {
    const file = join(checkout, name);
    const manifest = readFileSync(file, 'utf8');
    assert.equal([...manifest.matchAll(dependency)].length, 1, 'Expected one compiler dependency in ' + name);
    writeFileSync(file, manifest.replace(dependency, (_, key) => key + JSON.stringify(localVersion)));
  }
  return { compilerArchive, localVersion };
}
