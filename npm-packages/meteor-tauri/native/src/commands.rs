use tauri::{command, State};

use crate::{downloader, Error, MeteorWebappState, Result};

#[command]
pub async fn check_for_updates(state: State<'_, MeteorWebappState>) -> Result<bool> {
    let shared = state.inner.clone();
    let downloads = state.downloads.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = downloads.lock().unwrap();
        let (root, directory) = {
            let state = shared.lock().unwrap();
            (state.backend.server_url.clone(), state.versions.clone())
        };
        let (json, manifest) = downloader::fetch_manifest(&root)?;
        {
            let inner = shared.lock().unwrap();
            if !inner.accepts(&manifest)? {
                return Ok(false);
            }
            if inner
                .pending
                .as_ref()
                .is_some_and(|b| b.version == manifest.version)
            {
                return Ok(true);
            }
        }
        let tmp = tempfile::Builder::new()
            .prefix("download-")
            .tempdir_in(&directory)?;
        downloader::download_bundle(&root, tmp.path(), &json, &manifest)?;
        let mut inner = shared.lock().unwrap();
        if !inner.accepts(&manifest)? {
            return Ok(false);
        }
        inner.stage(tmp, &manifest.version)?;
        Ok(true)
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

#[command]
pub fn switch_pending_version(state: State<'_, MeteorWebappState>) -> Result<()> {
    state.inner.lock().unwrap().switch_pending()
}

#[command]
pub fn startup_did_complete(state: State<'_, MeteorWebappState>, version: String) -> Result<()> {
    state.inner.lock().unwrap().confirm(&version)
}
