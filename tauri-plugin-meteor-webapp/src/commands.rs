use tauri::{command, AppHandle, Emitter, Runtime, State};

use crate::downloader::{download_bundle, fetch_manifest};
use crate::asset_bundle::AssetBundle;
use crate::error::Result;
use crate::MeteorWebappState;

/// Check the server for a new client version and, if found, download it as the
/// pending bundle. Emits `meteor-webapp://new-version-ready` on success so the
/// JS side (autoupdate) can trigger a reload.
#[command]
pub async fn check_for_updates<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MeteorWebappState>,
) -> Result<()> {
    let (root_url, versions_dir, current_version) = {
        let inner = state.0.lock().unwrap();
        (
            inner.root_url.clone(),
            inner.versions_dir.clone(),
            inner.current.as_ref().map(|b| b.version.clone()),
        )
    };

    // Fetch and parse the manifest first so we can compare versions before
    // downloading anything. An up-to-date app must not re-download the bundle.
    let (manifest_json, manifest) = tauri::async_runtime::spawn_blocking({
        let root_url = root_url.clone();
        move || fetch_manifest(&root_url)
    })
    .await
    .map_err(|e| crate::error::Error::Other(e.to_string()))??;

    let new_version = manifest.version.clone().unwrap_or_default();
    if Some(&new_version) == current_version.as_ref() {
        // Already up to date; nothing to download.
        return Ok(());
    }

    // Version changed: download the new bundle into a fresh pending directory.
    let pending_dir = versions_dir.join("pending");
    if pending_dir.exists() {
        let _ = std::fs::remove_dir_all(&pending_dir);
    }

    tauri::async_runtime::spawn_blocking({
        let root_url = root_url.clone();
        let pending_dir = pending_dir.clone();
        move || download_bundle(&root_url, &pending_dir, &manifest_json, &manifest)
    })
    .await
    .map_err(|e| crate::error::Error::Other(e.to_string()))??;

    let bundle = AssetBundle::load(pending_dir)?;
    {
        let mut inner = state.0.lock().unwrap();
        inner.pending = Some(bundle);
    }

    let _ = app.emit("meteor-webapp://new-version-ready", &new_version);
    Ok(())
}

/// Promote the pending bundle to current. Called before the webview reloads.
#[command]
pub async fn switch_pending_version(
    state: State<'_, MeteorWebappState>,
) -> Result<()> {
    let mut inner = state.0.lock().unwrap();
    if let Some(pending) = inner.pending.take() {
        inner.current = Some(pending);
    }
    Ok(())
}

/// Signal that the new version started up successfully (placeholder for the
/// "last known good" bookkeeping that prevents boot loops).
#[command]
pub async fn startup_did_complete(
    _state: State<'_, MeteorWebappState>,
) -> Result<()> {
    Ok(())
}
