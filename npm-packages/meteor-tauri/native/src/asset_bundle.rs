use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use crate::error::{Error, Result};

#[derive(Debug, Deserialize)]
pub struct ManifestEntry {
    pub path: String,
    pub url: Option<String>,
    #[serde(rename = "where")]
    pub location: String,
    pub digest: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetManifest {
    pub format: String,
    pub app_id: String,
    pub compatibility: String,
    pub version: String,
    pub manifest: Vec<ManifestEntry>,
    pub index: Option<String>,
}

impl AssetManifest {
    pub fn from_json(json: &str) -> Result<Self> {
        let data: Self = serde_json::from_str(json)?;
        if data.format != "web-program-pre1" || data.version.is_empty() || data.app_id.is_empty() {
            return Err(Error::IncompatibleManifest(data.format));
        }
        Ok(data)
    }
}

pub struct AssetBundle {
    pub directory: PathBuf,
    pub version: String,
    pub app_id: String,
    pub compatibility: String,
    url_map: HashMap<String, PathBuf>,
}

pub fn asset_path(base: &Path, name: &str) -> Result<PathBuf> {
    if name.is_empty()
        || name.contains(['\\', ':'])
        || name
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
        || !Path::new(name)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(Error::Download(format!("invalid asset path: {name}")));
    }
    Ok(base.join("assets").join(name))
}

impl AssetBundle {
    pub fn load(directory: PathBuf) -> Result<Self> {
        let manifest =
            AssetManifest::from_json(&std::fs::read_to_string(directory.join("program.json"))?)?;
        let mut url_map = HashMap::new();
        for entry in &manifest.manifest {
            if entry.location != "client" {
                continue;
            }
            if let Some(url) = &entry.url {
                let key = url.split('?').next().unwrap();
                let file = asset_path(&directory, &entry.path)?;
                if !file.is_file() {
                    return Err(Error::Download(format!("missing {}", entry.path)));
                }
                url_map.insert(key.to_string(), file.clone());
                if let Some(relative) = key.strip_prefix("/__cordova/") {
                    url_map.insert(format!("/{relative}"), file);
                }
            }
        }
        let index = directory.join("index.html");
        if !index.is_file() {
            return Err(Error::Download("missing index.html".into()));
        }
        url_map.insert("/".to_string(), index);
        Ok(Self {
            directory,
            version: manifest.version,
            app_id: manifest.app_id,
            compatibility: manifest.compatibility,
            url_map,
        })
    }

    pub fn file_for_url_path(&self, path: &str) -> Option<PathBuf> {
        self.url_map.get(path).cloned().or_else(|| {
            if path.rsplit('/').next()?.contains('.') {
                None
            } else {
                self.url_map.get("/").cloned()
            }
        })
    }
}
