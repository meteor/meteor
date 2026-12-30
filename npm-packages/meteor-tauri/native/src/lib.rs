//! Serve a packaged Meteor web program over loopback and switch compatible
//! downloaded versions through Meteor's native reload and startup callbacks.
mod asset_bundle;
mod commands;
mod downloader;
mod error;
mod state;
#[cfg(test)]
mod tests;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

use asset_bundle::AssetBundle;
pub use error::{Error, Result};
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use state::Backend;
use state::Bundles;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};
use tiny_http::{Header, Response, Server};

pub struct MeteorWebappState {
    inner: Arc<Mutex<Bundles>>,
    downloads: Arc<Mutex<()>>,
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("meteor-webapp")
        .invoke_handler(tauri::generate_handler![
            commands::check_for_updates, commands::switch_pending_version, commands::startup_did_complete,
        ])
        .setup(|app, _api| {
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let (initial, backend) = {
                // APK assets are not filesystem paths. Both mobile targets ship the
                // initial program in Tauri's asset table; updates still live on disk.
                let resolver = app.asset_resolver();
                let keys = resolver.iter().map(|(key, _)| key.into_owned()).collect();
                AssetBundle::embedded(keys, move |name| {
                    resolver.get_for_scheme(name.into(), false).map(|asset| asset.bytes)
                })?
            };
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let (initial, backend) = {
                let resources = app.path().resource_dir()?.join("application");
                let directory = if cfg!(debug_assertions) {
                    std::env::var_os("METEOR_FRONTEND_DIR").map(PathBuf::from).unwrap_or(resources)
                } else { resources };
                let backend: Backend = serde_json::from_slice(&std::fs::read(directory.join("meteor_tauri.json"))?)?;
                (AssetBundle::load(directory)?, backend)
            };
            let server = Arc::new(Server::http(("127.0.0.1", backend.asset_port)).map_err(|e| e.to_string())?);
            let bridge = format!("Object.assign(__meteor_runtime_config__, {});\n{}",
                serde_json::json!({ "ROOT_URL": backend.server_url, "DDP_DEFAULT_CONNECTION_URL": backend.ddp_url,
                    "ROOT_URL_PATH_PREFIX": "", "tauriPlatform": std::env::consts::OS }), include_str!("bridge.js"));
            let versions = app.path().app_data_dir()?.join("meteor-webapp")
                .join(backend.asset_port.to_string()).join("versions");
            let state = Arc::new(Mutex::new(Bundles::open(initial, backend,
                versions)?));
            for _ in 0..4 {
                let (server, state, bridge) = (server.clone(), state.clone(), bridge.clone());
                thread::spawn(move || serve(server, state, &bridge));
            }
            app.manage(MeteorWebappState { inner: state, downloads: Default::default() });
            Ok(())
        }).build()
}

fn serve(server: Arc<Server>, state: Arc<Mutex<Bundles>>, bridge: &str) {
    for request in server.incoming_requests() {
        let path = request.url().split('?').next().unwrap_or("/");
        let response = if path == "/cordova.js" {
            Some((
                "application/javascript".to_owned(),
                bridge.as_bytes().to_vec(),
            ))
        } else {
            let file = state.lock().unwrap().current.file_for_url_path(path);
            file.and_then(|(f, embedded)| {
                let bytes = match embedded {
                    Some(read) => read(f.to_str()?),
                    None => std::fs::read(&f).ok(),
                };
                bytes.map(|data| {
                    (
                        mime_guess::from_path(f).first_or_octet_stream().to_string(),
                        data,
                    )
                })
            })
        };
        if let Some((mime, data)) = response {
            let _ = request.respond(
                Response::from_data(data)
                    .with_header(Header::from_bytes("Content-Type", mime).unwrap())
                    .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()),
            );
        } else {
            let _ = request.respond(Response::empty(404));
        }
    }
}
