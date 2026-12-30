// Entry point for the Meteor + Tauri application.
//
// The meteor-webapp plugin serves the local Meteor client (desktop resources
// or embedded mobile assets) and installs Hot Code Push updates on disk.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_meteor_webapp::init())
        .run(tauri::generate_context!())
        .expect("error while running Meteor Tauri application");
}
