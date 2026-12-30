use crate::{
    asset_bundle::{AssetBundle, AssetManifest},
    Error, Result,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backend {
    pub asset_port: u16,
    pub server_url: String,
    pub ddp_url: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Selection {
    initial: String,
    confirmed: Option<String>,
    // Written before serving the trial. A cold start with a trial means the
    // previous webview never acknowledged Meteor.startup for this version.
    trial: Option<String>,
    rejected: Option<String>,
}

pub struct Bundles {
    pub backend: Backend,
    pub versions: PathBuf,
    pub current: AssetBundle,
    pub pending: Option<AssetBundle>,
    selection: Selection,
}

fn version_dir(versions: &Path, version: &str) -> PathBuf {
    versions.join(format!(
        "bundle-{}",
        hex::encode(Sha256::digest(version.as_bytes()))
    ))
}

impl Bundles {
    pub fn open(initial: AssetBundle, backend: Backend, versions: PathBuf) -> Result<Self> {
        fs::create_dir_all(&versions)?;
        let identity = serde_json::to_string(&(
            &initial.app_id,
            &initial.compatibility,
            &initial.version,
            &backend.server_url,
            &backend.ddp_url,
        ))?;
        let mut selection: Selection = fs::read(versions.join("selection.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .filter(|s: &Selection| s.initial == identity)
            .unwrap_or(Selection {
                initial: identity,
                ..Default::default()
            });
        if selection.trial.is_some() {
            selection.rejected = selection.trial.take();
        }
        let confirmed = selection.confirmed.as_ref().and_then(|v| {
            AssetBundle::load(version_dir(&versions, v))
                .ok()
                .filter(|b| {
                    b.version == *v
                        && b.app_id == initial.app_id
                        && b.compatibility == initial.compatibility
                })
        });
        if confirmed.is_none() {
            selection.confirmed = None;
        }
        let mut state = Self {
            current: confirmed.unwrap_or(initial),
            pending: None,
            selection: selection.clone(),
            versions,
            backend,
        };
        state.save(selection)?;
        state.clean();
        Ok(state)
    }

    fn save(&mut self, next: Selection) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(&self.versions)?;
        serde_json::to_writer(file.as_file_mut(), &next)?;
        file.as_file().sync_all()?;
        file.persist(self.versions.join("selection.json"))
            .map_err(|e| e.error)?;
        self.selection = next;
        Ok(())
    }

    pub fn accepts(&self, manifest: &AssetManifest) -> Result<bool> {
        if manifest.app_id != self.current.app_id
            || manifest.compatibility != self.current.compatibility
        {
            return Err(Error::IncompatibleManifest(
                "application identity or native version changed".into(),
            ));
        }
        Ok(manifest.version != self.current.version
            && self.selection.trial.is_none()
            && self.selection.rejected.as_ref() != Some(&manifest.version))
    }

    pub fn stage(&mut self, tmp: tempfile::TempDir, version: &str) -> Result<()> {
        let target = version_dir(&self.versions, version);
        if target.exists() {
            fs::remove_dir_all(&target)?;
        }
        fs::rename(tmp.path(), &target)?;
        self.pending = Some(AssetBundle::load(target)?);
        Ok(())
    }

    pub fn switch_pending(&mut self) -> Result<()> {
        if let Some(bundle) = &self.pending {
            let next = Selection {
                trial: Some(bundle.version.clone()),
                ..self.selection.clone()
            };
            self.save(next)?;
            self.current = self.pending.take().unwrap();
        }
        Ok(())
    }

    pub fn confirm(&mut self, version: &str) -> Result<()> {
        if self.selection.trial.as_deref() == Some(version) && self.current.version == version {
            self.save(Selection {
                trial: None,
                confirmed: Some(version.into()),
                rejected: None,
                ..self.selection.clone()
            })?;
            self.clean();
        }
        Ok(())
    }

    fn clean(&self) {
        if let Ok(entries) = fs::read_dir(&self.versions) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if (name.starts_with("bundle-") || name.starts_with("download-"))
                    && entry.path() != self.current.directory
                    && !self
                        .pending
                        .as_ref()
                        .is_some_and(|b| b.directory == entry.path())
                {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }
}
