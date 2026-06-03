# meteor-tauri

Staging ground for the native Rust artifacts that power Meteor's Tauri
deployment target. The CLI/build-system integration lives in the `meteor`
repository under `tools/tauri/` and the `web.tauri` arch wired across
`tools/` and `packages/`.

## Contents

- `tauri-plugin-meteor-webapp/` — Tauri 2 plugin (Rust) that serves the Meteor
  client bundle from disk over a local HTTP server (`http://127.0.0.1:<port>/`)
  and implements Hot Code Push (download new bundle, swap on reload), mirroring
  `cordova-plugin-meteor-webapp`. Serving over HTTP (rather than a custom URI
  scheme) preserves the strict `<script>` execution order the Meteor client
  requires.

## How it fits together

```
meteor build ../out --server=https://example.com
        │
        ▼
tools/tauri/builder.js        copies programs/web.tauri → frontend/, writes
  (TauriBuilder)              index.html (with __meteor_runtime_config__) and
                             tauri.conf.json
        │
        ▼
tools/tauri/project.js        scaffolds src-tauri (from tools/tauri/skeleton),
  (TauriProject)             copies this plugin crate alongside, runs the
                             Tauri CLI to produce a native bundle
        │
        ▼
src-tauri/src/lib.rs          registers tauri_plugin_meteor_webapp::init()
                             → serves bundle + HCP at runtime
```

## Roadmap

- macOS: build + run + HCP (first target).
- Then iOS / Android / Windows / Linux (the `web.tauri` arch and CLI are already
  structured to extend to these).
- Eventually move this crate into `meteor/npm-packages/` (or publish to
  crates.io) for upstreaming into Meteor core.
