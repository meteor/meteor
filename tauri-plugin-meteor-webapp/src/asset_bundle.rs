use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use crate::error::{Error, Result};

/// A single entry in a Meteor client program manifest (program.json).
///
/// Several fields mirror the on-disk manifest schema but are not yet consumed
/// by the runtime; they are retained for forward compatibility and clearer
/// deserialization.
#[derive(Debug, Clone, Deserialize)]
#[allow(dead_code)]
pub struct ManifestEntry {
    pub path: String,
    pub url: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "where")]
    pub where_: Option<String>,
    pub cacheable: Option<bool>,
    pub hash: Option<String>,
    #[serde(rename = "sourceMap")]
    pub source_map: Option<String>,
    #[serde(rename = "sourceMapUrl")]
    pub source_map_url: Option<String>,
}

/// Parsed program.json describing a Meteor client bundle.
#[derive(Debug, Clone, Deserialize)]
pub struct AssetManifest {
    pub format: Option<String>,
    pub version: Option<String>,
    #[serde(default)]
    pub manifest: Vec<ManifestEntry>,
}

impl AssetManifest {
    pub fn from_json(json: &str) -> Result<Self> {
        let parsed: AssetManifest = serde_json::from_str(json)?;
        if let Some(format) = &parsed.format {
            if format != "web-program-pre1" {
                return Err(Error::IncompatibleManifest(format.clone()));
            }
        }
        Ok(parsed)
    }

    pub fn from_file(path: &Path) -> Result<Self> {
        let json = std::fs::read_to_string(path)?;
        Self::from_json(&json)
    }
}

/// An on-disk Meteor client bundle: a directory containing program.json,
/// index.html and the client assets. Maps URL paths to files on disk.
#[derive(Debug, Clone)]
pub struct AssetBundle {
    pub directory: PathBuf,
    pub version: String,
    /// Maps a request URL path (e.g. "/app/foo.js") to a file on disk.
    url_map: HashMap<String, PathBuf>,
}

impl AssetBundle {
    /// Load a bundle from a directory that contains program.json and assets.
    pub fn load(directory: PathBuf) -> Result<Self> {
        let manifest_path = directory.join("program.json");
        let manifest = AssetManifest::from_file(&manifest_path)?;

        let mut url_map = HashMap::new();
        for entry in &manifest.manifest {
            if entry.where_.as_deref() != Some("client") {
                continue;
            }
            if let Some(url) = &entry.url {
                // Reject manifest paths that would escape the bundle directory
                // (path traversal); skip such entries rather than mapping them.
                if let Some(file) = safe_join(&directory, &entry.path) {
                    url_map.insert(strip_query(url), file);
                }
            }
        }

        // The index page is served at "/".
        let index = directory.join("index.html");
        if index.exists() {
            url_map.insert("/".to_string(), index);
        }

        Ok(AssetBundle {
            directory,
            version: manifest.version.unwrap_or_else(|| "unknown".into()),
            url_map,
        })
    }

    /// Resolve a request URL path to a file on disk, falling back to index.html
    /// for client-side routed paths.
    pub fn file_for_url_path(&self, url_path: &str) -> Option<PathBuf> {
        let key = strip_query(url_path);
        if let Some(file) = self.url_map.get(&key) {
            return Some(file.clone());
        }
        // SPA fallback: serve index.html for navigation requests (paths that
        // look like routes), but not for missing static assets — returning HTML
        // in place of a missing .js/.css would mask the real error.
        let looks_like_asset = key
            .rsplit('/')
            .next()
            .map(|seg| seg.contains('.'))
            .unwrap_or(false);
        if looks_like_asset {
            return None;
        }
        self.url_map.get("/").cloned()
    }
}

fn strip_leading_slash(p: &str) -> &str {
    p.strip_prefix('/').unwrap_or(p)
}

/// Joins a manifest-relative path onto `base`, returning `None` if the result
/// would escape `base` (a leading `/`, a `..` component, or a Windows drive
/// prefix). Prevents a malformed or malicious manifest from making the local
/// server read files outside the bundle directory.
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

fn strip_query(u: &str) -> String {
    match u.split_once('?') {
        Some((path, _)) => path.to_string(),
        None => u.to_string(),
    }
}
