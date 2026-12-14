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

type Reader = std::sync::Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync>;

pub struct AssetBundle {
    pub directory: PathBuf,
    pub version: String,
    pub app_id: String,
    pub compatibility: String,
    url_map: HashMap<String, PathBuf>,
    embedded: Option<Reader>,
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
        Self::from_manifest(directory, manifest, None, Path::is_file)
    }

    #[cfg(any(test, target_os = "android", target_os = "ios"))]
    pub fn embedded(
        keys: std::collections::HashSet<String>,
        read: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Result<(Self, crate::state::Backend)> {
        // The resolver can fall back to index.html for missing files. Require
        // exact keys, including every manifest entry, before accepting a bundle.
        let exists = |path: &Path| keys.contains(&format!("/{}", path.display()));
        let required = |key: &str| {
            if keys.contains(key) {
                if let Some(data) = read(key) {
                    return Ok(data);
                }
            }
            Err(Error::Other(format!("missing embedded {key}")))
        };
        let backend = serde_json::from_slice(&required("/meteor_tauri.json")?)?;
        let json = String::from_utf8(required("/program.json")?)
            .map_err(|e| Error::Other(e.to_string()))?;
        let manifest = AssetManifest::from_json(&json)?;
        let bundle = Self::from_manifest(
            PathBuf::new(),
            manifest,
            Some(std::sync::Arc::new(read)),
            exists,
        )?;
        Ok((bundle, backend))
    }

    fn from_manifest(
        directory: PathBuf,
        manifest: AssetManifest,
        embedded: Option<Reader>,
        exists: impl Fn(&Path) -> bool,
    ) -> Result<Self> {
        let mut url_map = HashMap::new();
        for entry in &manifest.manifest {
            if entry.location != "client" {
                continue;
            }
            if let Some(url) = &entry.url {
                let key = url.split('?').next().unwrap();
                let file = asset_path(&directory, &entry.path)?;
                if !exists(&file) {
                    return Err(Error::Download(format!("missing {}", entry.path)));
                }
                url_map.insert(key.to_string(), file.clone());
                if let Some(relative) = key.strip_prefix("/__cordova/") {
                    url_map.insert(format!("/{relative}"), file);
                }
            }
        }
        let index = directory.join("index.html");
        if !exists(&index) {
            return Err(Error::Download("missing index.html".into()));
        }
        url_map.insert("/".to_string(), index);
        Ok(Self {
            directory,
            version: manifest.version,
            app_id: manifest.app_id,
            compatibility: manifest.compatibility,
            url_map,
            embedded,
        })
    }

    pub fn file_for_url_path(&self, path: &str) -> Option<(PathBuf, Option<Reader>)> {
        self.url_map
            .get(path)
            .cloned()
            .or_else(|| {
                if path.rsplit('/').next()?.contains('.') {
                    None
                } else {
                    self.url_map.get("/").cloned()
                }
            })
            .map(|file| (file, self.embedded.clone()))
    }
}
