use super::*;
use asset_bundle::AssetManifest;
use std::{fs, path::Path};

fn web_program(dir: &Path, version: &str) -> AssetBundle {
    fs::create_dir_all(dir).unwrap();
    let json = serde_json::json!({"format": "web-program-pre1", "appId": "app",
        "compatibility": "native/1", "version": version, "manifest": []});
    fs::write(dir.join("program.json"), json.to_string()).unwrap();
    fs::write(dir.join("index.html"), version).unwrap();
    AssetBundle::load(dir.into()).unwrap()
}

fn open(root: &Path, initial: &str) -> Bundles {
    Bundles::open(
        web_program(&root.join("initial"), initial),
        Backend {
            asset_port: 12345,
            server_url: "https://example.test/".into(),
            ddp_url: "https://example.test/".into(),
        },
        root.join("versions"),
    )
    .unwrap()
}

fn promote(root: &Path, state: &mut Bundles, version: &str) {
    let dir = tempfile::tempdir_in(root).unwrap();
    web_program(dir.path(), version);
    state.stage(dir, version).unwrap();
    state.switch_pending().unwrap();
}

#[test]
fn cold_start_requires_confirmation_and_native_replacement_resets_selection() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let mut bundles = open(root, "embedded");
    promote(root, &mut bundles, "good");
    bundles.confirm("good").unwrap();
    let mut bundles = open(root, "embedded");
    assert_eq!(bundles.current.version, "good");
    promote(root, &mut bundles, "broken");
    bundles.confirm("good").unwrap(); // Late callback from the previous page.
    let bundles = open(root, "embedded");
    assert_eq!(bundles.current.version, "good");
    let mut manifest = AssetManifest::from_json(
        &fs::read_to_string(bundles.current.directory.join("program.json")).unwrap(),
    )
    .unwrap();
    manifest.version = "broken".into();
    assert!(!bundles.accepts(&manifest).unwrap());
    manifest.version = "next".into();
    manifest.compatibility = "native/2".into();
    assert!(matches!(
        bundles.accepts(&manifest),
        Err(Error::IncompatibleManifest(_))
    ));
    assert_eq!(
        open(root, "new-native-build").current.version,
        "new-native-build"
    );
}

#[test]
fn incomplete_download_never_becomes_a_bundle() {
    let server = Server::http(("127.0.0.1", 0)).unwrap();
    let url = format!("http://{}", server.server_addr());
    let json = serde_json::json!({"format":"web-program-pre1", "appId":"app",
        "compatibility":"native/1", "version":"update", "index":"new page",
        "manifest":[{"path":"app.js","where":"client","url":"/app.js","digest":"wrong"}]})
    .to_string();
    let manifest = AssetManifest::from_json(&json).unwrap();
    let worker = thread::spawn(move || {
        let req = server.recv().unwrap();
        assert_eq!(req.url(), "/__cordova/app.js?meteor_dont_serve_index=true");
        req.respond(Response::from_string("different content"))
            .unwrap();
    });
    let tmp = tempfile::tempdir().unwrap();
    assert!(matches!(
        downloader::download_bundle(&url, tmp.path(), &json, &manifest),
        Err(Error::VersionMismatch { .. })
    ));
    worker.join().unwrap();
    assert!(AssetBundle::load(tmp.path().into()).is_err());
    assert!(matches!(
        downloader::fetch_manifest(&url),
        Err(Error::Download(_))
    ));
}
