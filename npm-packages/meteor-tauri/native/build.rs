const COMMANDS: &[&str] = &[
    "check_for_updates",
    "startup_did_complete",
    "switch_pending_version",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
