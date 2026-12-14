use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::time::Duration;

use crate::asset_bundle::{asset_path, AssetManifest};
use crate::error::{Error, Result};
use sha2::{Digest, Sha256};

fn request(url: &str) -> Result<ureq::Response> {
    ureq::get(url)
        .timeout(Duration::from_secs(30))
        .call()
        .map_err(|e| Error::Download(e.to_string()))
}

pub fn fetch_manifest(root_url: &str) -> Result<(String, AssetManifest)> {
    let url = format!("{}/__tauri/manifest.json", root_url.trim_end_matches('/'));
    let json = request(&url)?.into_string()?;
    let manifest = AssetManifest::from_json(&json)?;
    Ok((json, manifest))
}

pub fn download_bundle(
    root: &str,
    dest: &Path,
    json: &str,
    manifest: &AssetManifest,
) -> Result<()> {
    let mut downloaded = std::collections::HashMap::new();
    for entry in &manifest.manifest {
        if entry.location != "client" {
            continue;
        }
        let path = asset_path(dest, &entry.path)?;
        let url = entry
            .url
            .as_deref()
            .and_then(|u| u.split('?').next())
            .and_then(|u| u.strip_prefix('/'))
            .ok_or_else(|| Error::Download("missing asset URL".into()))?;
        let relative = url.strip_prefix("__cordova/").unwrap_or(url);
        let asset_url = format!(
            "{}/__cordova/{}?meteor_dont_serve_index=true",
            root.trim_end_matches('/'),
            relative
        );
        // Isobuild can expose the same file at both /x and /__cordova/x.
        if let Some(previous) = downloaded.insert(&entry.path, &entry.digest) {
            if previous != &entry.digest {
                return Err(Error::Download("conflicting asset digests".into()));
            }
            continue;
        }
        fs::create_dir_all(path.parent().unwrap())?;
        let mut file = fs::File::create_new(&path)?;
        io::copy(&mut request(&asset_url)?.into_reader(), &mut file)?;
        file.flush()?;
        let mut digest = Sha256::new();
        io::copy(&mut fs::File::open(&path)?, &mut digest)?;
        let actual = hex::encode(digest.finalize());
        if entry.digest.as_deref() != Some(&actual) {
            return Err(Error::VersionMismatch {
                expected: entry.digest.clone().unwrap_or_default(),
                actual,
            });
        }
    }
    let html = manifest
        .index
        .as_ref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| Error::Download("missing desktop bootstrap".into()))?;
    fs::write(dest.join("index.html"), html)?;
    fs::write(dest.join("program.json"), json)?;
    Ok(())
}
