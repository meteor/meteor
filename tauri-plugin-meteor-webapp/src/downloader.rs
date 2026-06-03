use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use crate::asset_bundle::AssetManifest;
use crate::error::{Error, Result};

/// Fetches and parses the client bundle manifest for the `web.tauri` arch from
/// the Meteor server, returning both the raw JSON (so it can be written to disk
/// verbatim as program.json) and the parsed manifest. Callers compare the
/// manifest version against the current bundle before downloading assets.
pub fn fetch_manifest(root_url: &str) -> Result<(String, AssetManifest)> {
    let base = root_url.trim_end_matches('/');
    let manifest_url = format!("{}/__tauri/manifest.json", base);
    let manifest_json = http_get_string(&manifest_url)?;
    let manifest = AssetManifest::from_json(&manifest_json)?;
    Ok((manifest_json, manifest))
}

/// Downloads a Meteor client bundle described by `manifest` into `dest`.
///
/// Mirrors cordova-plugin-meteor-webapp's AssetBundleDownloader: it writes the
/// manifest as program.json, then downloads each client asset. Assets (except
/// index.html) are requested with `?meteor_dont_serve_index=true` so the server
/// doesn't fall back to serving index.html for missing files. Fetch the
/// manifest first via `fetch_manifest` and compare versions so an up-to-date
/// app doesn't re-download the entire bundle.
pub fn download_bundle(
    root_url: &str,
    dest: &Path,
    manifest_json: &str,
    manifest: &AssetManifest,
) -> Result<()> {
    let base = root_url.trim_end_matches('/');

    fs::create_dir_all(dest)?;
    fs::write(dest.join("program.json"), manifest_json)?;

    for entry in &manifest.manifest {
        if entry.where_.as_deref() != Some("client") {
            continue;
        }
        let url_path = match &entry.url {
            Some(u) => u,
            None => continue,
        };

        // Resolve the on-disk destination, rejecting any manifest path that
        // would escape `dest` (path traversal via "..", absolute paths, etc.).
        let file_path = safe_join(dest, &entry.path).ok_or_else(|| {
            Error::Download(format!("unsafe asset path in manifest: {}", entry.path))
        })?;

        let is_index = entry.path == "index.html" || url_path == "/";
        let mut asset_url = format!("{}{}", base, strip_query(url_path));
        if !is_index {
            let sep = if asset_url.contains('?') { '&' } else { '?' };
            asset_url.push(sep);
            asset_url.push_str("meteor_dont_serve_index=true");
        }

        let bytes = http_get_bytes(&asset_url)?;

        if let Some(parent) = file_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&file_path, &bytes)?;

        if let Some(expected) = &entry.hash {
            verify_hash(&file_path, expected)?;
        }
    }

    Ok(())
}

/// Joins a manifest-relative path onto `base`, returning `None` if the result
/// would escape `base` (a leading `/`, a `..` component, or a Windows drive
/// prefix). Prevents a malicious or malformed manifest from reading or writing
/// files outside the bundle directory.
fn safe_join(base: &Path, rel: &str) -> Option<PathBuf> {
    let mut out = base.to_path_buf();
    for comp in Path::new(strip_leading_slash(rel)).components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return None;
            }
        }
    }
    Some(out)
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
