// This file contains a package.json for the dependencies of the command-line
// tool.

// We put this in a JS file so that it can contain comments. It is processed
// into a package.json file by generate-dev-bundle.sh.

var packageJson = {
  name: "meteor-dev-bundle-tool",
  private: true,
  dependencies: {
    // Explicit dependency because we are replacing it with a bundled version
    // and we want to make sure there are no dependencies on a higher version
    npm: "11.21.3",
    "node-gyp": "12.4.0",
    // Required by argon2's install script when Meteor rebuilds native
    // dependencies in its isolated npm environment.
    "cross-env": "10.0.0",
    "node-gyp-build": "4.8.4",
    "@mapbox/node-pre-gyp": "2.0.3",
    typescript: "5.9.3",
    "@meteorjs/babel": "7.20.3-beta.0",
    // Keep the versions of these packages consistent with the versions
    // found in dev-bundle-server-package.js.
    "@meteorjs/reify": "0.25.4",
    // So that Babel can emit require("@babel/runtime/helpers/...") calls.
    "@babel/runtime": "7.29.10",
    // For backwards compatibility with isopackets that still depend on
    // babel-runtime rather than @babel/runtime.
    "babel-runtime": "7.0.0-beta.3",
    "@types/underscore": "1.11.15",
    underscore: "1.13.8",
    "source-map-support": "https://github.com/meteor/node-source-map-support/tarball/1912478769d76e5df4c365e147f25896aee6375e",
    "@types/semver": "7.5.8",
    semver: "7.6.3",
    // The CLI uses the callback and streaming APIs shared by request and its maintained fork.
    request: "npm:@cypress/request@4.0.1",
    "graceful-fs": "4.2.11",
    'tar-fs': "2.1.6",
    // Fork of kexec@3.0.0 with my Node.js 12 compatibility PR
    // https://github.com/jprichardson/node-kexec/pull/37 applied.
    // TODO: We should replace this with: https://github.com/jprichardson/node-kexec/pull/38
    kexec: "https://github.com/meteor/node-kexec/tarball/f29f54037c7db6ad29e1781463b182e5929215a0",
    "source-map": "0.7.4",
    chalk: "4.1.2",
    // TODO: maybe replace with https://www.npmjs.com/package/better-sqlite3
    sqlite3: "5.1.7",
    inquirer: "8.2.7",
    // Live-search multi-select prompt used by `meteor add` interactive mode.
    "inquirer-checkbox-plus-prompt": "1.4.2",
    "http-proxy-3": "1.22.0",
    "is-reachable": "3.1.0",
    "wordwrap": "1.0.0",
    "moment": "2.31.0",
    "rimraf": "2.6.2",
    "glob": "14.0.8",
    ignore: "7.0.5",
    // XXX: When we update this, see if it fixes this Github issue:
    // https://github.com/jgm/CommonMark/issues/276 . If it does, remove the
    // workaround from the tool.
    "commonmark": "0.15.0",
    escope: "4.0.0",
    split2: "3.2.2",
    multipipe: "2.0.1",
    pathwatcher: "8.1.2",
    "vscode-nsfw": "2.1.8",
    "@parcel/watcher": "2.5.6",
    // The @wry/context package version must be compatible with the
    // version constraint imposed by optimism/package.json.
    optimism: "0.18.1",
    "@wry/context": "0.7.4",
    'lru-cache': '6.0.0',
    "anser": "2.1.1",
    'xmlbuilder2': '1.8.1',
    "ws": "7.5.14",
    "open":"8.4.2",
    "acorn": "8.14.1",
  }
};

if (process.platform === 'win32') {
  // Remove dependencies that do not work on Windows
  delete packageJson.dependencies.netroute;
  delete packageJson.dependencies.kexec;
}

process.stdout.write(JSON.stringify(packageJson, null, 2) + '\n');
