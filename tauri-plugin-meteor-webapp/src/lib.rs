//! Tauri plugin that serves a Meteor client bundle from disk and implements
//! Hot Code Push, mirroring cordova-plugin-meteor-webapp.
//!
//! At startup the plugin loads the initial client bundle that the Meteor Tauri
//! builder embedded in the app (under `frontend/application`) and serves it from
//! a tiny local HTTP server bound to 127.0.0.1. Serving over http:// (rather
//! than a custom URI scheme) is required so the webview preserves strict
//! <script> execution order, which the Meteor client bundle depends on.
//! `check_for_updates` downloads a new bundle from the Meteor server; once
//! downloaded it becomes the pending bundle and the JS side reloads to switch
//! to it.

mod asset_bundle;
mod commands;
mod downloader;
mod error;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};
use tiny_http::{Header, Response as HttpResponse, Server};

pub use error::{Error, Result};

use asset_bundle::AssetBundle;

/// Mutable plugin state.
pub struct Inner {
    /// Base URL of the Meteor server (from __meteor_runtime_config__.ROOT_URL).
    pub root_url: String,
    /// Directory under app data where downloaded bundle versions are stored.
    pub versions_dir: PathBuf,
    /// The bundle currently being served.
    pub current: Option<AssetBundle>,
    /// A downloaded bundle waiting to be switched in on next reload.
    pub pending: Option<AssetBundle>,
}

pub struct MeteorWebappState(pub Arc<Mutex<Inner>>);

// Injected into every webview before page scripts run. Forwards JS errors and
// console.error to the local server's /__log endpoint for diagnostics.
const INIT_SCRIPT: &str = r#"
(function () {
  function beacon(kind, msg) {
    try {
      fetch("/__log?kind=" + encodeURIComponent(kind) +
        "&msg=" + encodeURIComponent(msg));
    } catch (e) {}
  }
  window.addEventListener("error", function (e) {
    beacon("error", (e && e.message ? e.message : "error") +
      " @ " + (e && e.filename ? e.filename : "?") + ":" +
      (e && e.lineno ? e.lineno : "?"));
  });
  window.addEventListener("unhandledrejection", function (e) {
    beacon("rejection", String(e && e.reason ? e.reason : e));
  });
})();
"#;

/// Initialize the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("meteor-webapp")
        .invoke_handler(tauri::generate_handler![
            commands::check_for_updates,
            commands::switch_pending_version,
            commands::startup_did_complete,
        ])
        .js_init_script(INIT_SCRIPT.to_string())
        .setup(|app, _api| {
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir());
            let versions_dir = app_data.join("meteor-webapp").join("versions");
            std::fs::create_dir_all(&versions_dir).map_err(|e| {
                format!("meteor-webapp: failed to create versions dir: {e}")
            })?;

            // Locate the client bundle (the `frontend/application` directory the
            // Meteor Tauri builder produced: program.json + index.html + assets).
            //
            // In `meteor run` (dev) the runner exports its absolute path via
            // METEOR_FRONTEND_DIR. In a packaged app it is bundled as a Tauri
            // resource, so we probe the resource dir for the layouts Tauri may
            // produce (frontendDist contents are flattened into Resources/).
            let resource_dir = app.path().resource_dir().ok();
            let candidates: Vec<PathBuf> = std::env::var("METEOR_FRONTEND_DIR")
                .ok()
                .map(PathBuf::from)
                .into_iter()
                .chain(resource_dir.iter().flat_map(|d| {
                    vec![
                        d.join("application"),
                        d.join("frontend").join("application"),
                        d.clone(),
                    ]
                }))
                .collect();

            let initial_dir = candidates
                .into_iter()
                .find(|d| d.join("program.json").exists());

            // Determine the asset-server port. The Meteor builder writes
            // meteor_tauri.json next to program.json and uses the same port for
            // the static window URL in tauri.conf.json; dev runs may override it
            // via METEOR_TAURI_ASSET_PORT. The two MUST match or the window
            // loads nothing.
            let port = std::env::var("METEOR_TAURI_ASSET_PORT")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
                .or_else(|| {
                    initial_dir
                        .as_ref()
                        .and_then(|d| {
                            std::fs::read_to_string(d.join("meteor_tauri.json")).ok()
                        })
                        .and_then(|s| {
                            serde_json::from_str::<serde_json::Value>(&s).ok()
                        })
                        .and_then(|v| {
                            v.get("assetPort").and_then(|p| p.as_u64()).map(|p| p as u16)
                        })
                });

            // The window (from tauri.conf.json) loads from a fixed port, so an
            // ephemeral fallback would leave it pointing at an unreachable URL.
            // Fail fast instead of silently binding port 0.
            let port = port.ok_or_else(|| {
                "meteor-webapp: could not determine the asset-server port \
                 (set METEOR_TAURI_ASSET_PORT or provide meteor_tauri.json)"
                    .to_string()
            })?;

            let current = initial_dir.and_then(|d| {
                match AssetBundle::load(d.clone()) {
                    Ok(b) => Some(b),
                    Err(e) => {
                        eprintln!(
                            "meteor-webapp: failed to load bundle at {}: {}",
                            d.display(),
                            e
                        );
                        None
                    }
                }
            });

            if current.is_none() {
                eprintln!(
                    "meteor-webapp: no client bundle found (set \
                     METEOR_FRONTEND_DIR or bundle frontend/application)"
                );
            }

            // The ROOT_URL is provided at build time via the bundled runtime
            // config; default to empty until the first asset request sets it.
            let root_url = std::env::var("METEOR_ROOT_URL").unwrap_or_default();

            let inner = Arc::new(Mutex::new(Inner {
                root_url,
                versions_dir,
                current,
                pending: None,
            }));

            // Bind the local asset server to the agreed-upon port. The static
            // window in tauri.conf.json loads from http://127.0.0.1:<port>/.
            let server = Server::http(("127.0.0.1", port)).map_err(|e| {
                format!("meteor-webapp: failed to start server on port {port}: {e}")
            })?;
            let port = server
                .server_addr()
                .to_ip()
                .map(|addr| addr.port())
                .unwrap_or(port);
            let server = Arc::new(server);
            for _ in 0..4 {
                let server = server.clone();
                let inner = inner.clone();
                thread::spawn(move || serve_loop(server, inner));
            }
            eprintln!("meteor-webapp: serving on http://127.0.0.1:{port}/");

            app.manage(MeteorWebappState(inner));

            Ok(())
        })
        .build()
}

// Serve requests from the local HTTP server, mapping URL paths to bundle files.
fn serve_loop(server: Arc<Server>, inner: Arc<Mutex<Inner>>) {
    // Per-request 200/404 tracing is very noisy (Meteor loads many assets), so
    // gate it behind METEOR_TAURI_DEBUG. Errors are always reported.
    let debug = std::env::var_os("METEOR_TAURI_DEBUG").is_some();
    for request in server.incoming_requests() {
        let raw = request.url().to_string();
        let path = raw.split('?').next().unwrap_or("/");

        // Diagnostic beacon from the injected init script.
        if path == "/__log" {
            let query = raw.splitn(2, '?').nth(1).unwrap_or("");
            eprintln!("meteor-webapp: [js] {}", query);
            let _ = request.respond(HttpResponse::empty(200));
            continue;
        }

        let file = {
            let guard = inner.lock().unwrap();
            guard
                .current
                .as_ref()
                .and_then(|b| b.file_for_url_path(path))
        };

        match file.and_then(|f| std::fs::read(&f).ok().map(|data| (f, data))) {
            Some((file, data)) => {
                if debug {
                    eprintln!("meteor-webapp: 200 {} -> {}", path, file.display());
                }
                let header = Header::from_bytes(
                    &b"Content-Type"[..],
                    mime_for(&file).as_bytes(),
                )
                .unwrap();
                let _ = request
                    .respond(HttpResponse::from_data(data).with_header(header));
            }
            None => {
                if debug {
                    eprintln!("meteor-webapp: 404 {}", path);
                }
                let _ = request.respond(HttpResponse::empty(404));
            }
        }
    }
}

fn mime_for(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

