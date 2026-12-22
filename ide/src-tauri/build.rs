// App commands get generated `allow-<command>` permissions and are denied unless a capability grants them
// (Tauri 2.12 otherwise allows every app command to every local window). Every command in
// `generate_handler!` (src/lib.rs) must be listed here and granted in capabilities/default.json.
const COMMANDS: &[&str] = &[
    "list_songs",
    "open_song",
    "save_song",
    "save_draft",
    "create_song",
    "list_genres",
    "parse_header",
    "record_playback",
    "app_ready",
    "midi_inputs",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run tauri-build");
}
