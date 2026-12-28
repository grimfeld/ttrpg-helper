// Bootstrap only: opens the window from tauri.conf.json. Logic belongs in Core.
// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod data_folder_lock;
mod media_import;
mod session_end;

fn main() -> tauri::Result<()> {
    tauri::Builder::default()
        .setup(data_folder_lock::open_main_window)
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(media_import::PickedImages::default())
        .on_window_event(session_end::exit_with_main_window)
        .invoke_handler(tauri::generate_handler![
            media_import::pick_images,
            media_import::read_picked_image
        ])
        .run(tauri::generate_context!())
}
