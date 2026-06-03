use std::fs;
use std::path::{Path, PathBuf};

use crate::asset_bundle::AssetManifest;
use crate::error::{Error, Result};

/// Downloads a new Meteor client bundle from the server into `dest`.
///
/// Mirrors cordova-plugin-meteor-webapp's AssetBundleDownloader: it fetches the
/// manifest for the `web.tauri` arch, then downloads each client asset. Assets
/// (except index.html) are requested with `?meteor_dont_serve_index=true` so the
/// server doesn't fall back to serving index.html for missing files.
pub fn download_bundle(root_url: &str, dest: &Path) -> Result<AssetManifest> {
    let base = root_url.trim_end_matches('/');
    let manifest_url = format!("{}/__tauri/manifest.json", base);

    let manifest_json = http_get_string(&manifest_url)?;
    let manifest = AssetManifest::from_json(&manifest_json)?;

    fs::create_dir_all(dest)?;
    fs::write(dest.join("program.json"), &manifest_json)?;

    for entry in &manifest.manifest {
        if entry.where_.as_deref() != Some("client") {
            continue;
        }
        let url_path = match &entry.url {
            Some(u) => u,
            None => continue,
        };

        let is_index = entry.path == "index.html" || url_path == "/";
        let mut asset_url = format!("{}{}", base, strip_query(url_path));
        if !is_index {
            let sep = if asset_url.contains('?') { '&' } else { '?' };
            asset_url.push(sep);
            asset_url.push_str("meteor_dont_serve_index=true");
        }

        let bytes = http_get_bytes(&asset_url)?;

        let file_path = dest.join(strip_leading_slash(&entry.path));
        if let Some(parent) = file_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&file_path, &bytes)?;

        if let Some(expected) = &entry.hash {
            verify_hash(&file_path, expected)?;
        }
    }

    Ok(manifest)
}

fn verify_hash(path: &PathBuf, expected: &str) -> Result<()> {
    use sha1::{Digest, Sha1};
    let bytes = fs::read(path)?;
    let mut hasher = Sha1::new();
    hasher.update(&bytes);
    let actual = hex::encode(hasher.finalize());
    if actual != expected {
        return Err(Error::VersionMismatch {
            expected: expected.to_string(),
            actual,
        });
    }
    Ok(())
}

fn http_get_string(url: &str) -> Result<String> {
    ureq::get(url)
        .call()
        .map_err(|e| Error::Download(e.to_string()))?
        .into_string()
        .map_err(|e| Error::Download(e.to_string()))
}

fn http_get_bytes(url: &str) -> Result<Vec<u8>> {
    let resp = ureq::get(url)
        .call()
        .map_err(|e| Error::Download(e.to_string()))?;
    let mut buf = Vec::new();
    resp.into_reader()
        .read_to_end(&mut buf)
        .map_err(|e| Error::Download(e.to_string()))?;
    Ok(buf)
}

fn strip_leading_slash(p: &str) -> &str {
    p.strip_prefix('/').unwrap_or(p)
}

fn strip_query(u: &str) -> &str {
    match u.split_once('?') {
        Some((path, _)) => path,
        None => u,
    }
}
