mod commands;

use commands::player::VlcManager;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            // Point VLC at bundled plugins when running from an AppImage/deb package.
            // On a plain install the system path is fine; this only overrides when the
            // bundled directory actually exists (i.e. we shipped it).
            #[cfg(target_os = "linux")]
            if let Ok(resource_dir) = app.path().resource_dir() {
                let bundled_plugins = resource_dir.join("vlc/plugins");
                if bundled_plugins.exists() {
                    // SAFETY: called in setup before worker threads start
                    unsafe { std::env::set_var("VLC_PLUGIN_PATH", bundled_plugins) };
                }
            }

            let vlc = VlcManager::new(app.handle().clone());
            app.manage(vlc);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Tauri does not drop managed state on exit, so the rclone serve
            // daemons must be reaped explicitly or they outlive the app.
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(vlc) = window.app_handle().try_state::<VlcManager>() {
                    vlc.shutdown_all();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::rclone::parse_rclone_config,
            commands::rclone::list_remote_path,
            commands::rclone::get_rclone_version,
            commands::store::save_api_keys,
            commands::store::load_api_keys,
            commands::store::save_rclone_config_content,
            commands::store::load_rclone_config_content,
            commands::scan::scan_library_files,
            commands::scan::parse_media_filename,
            commands::scan::hash_remote_path,
            commands::player::open_media,
            commands::player::start_stream_session,
            commands::player::player_play,
            commands::player::player_pause,
            commands::player::player_seek,
            commands::player::player_set_volume,
            commands::player::player_stop,
            commands::player::player_set_audio_track,
            commands::player::player_set_subtitle_track,
            commands::player::player_get_tracks,
            commands::player::stop_stream_session,
            commands::player::stop_all_sessions,
            commands::player::get_media_info,
            commands::player::download_book_to_temp,
            commands::player::cleanup_book_temp,
            commands::google::start_google_oauth,
            commands::google::save_google_tokens,
            commands::google::load_google_tokens,
            commands::google::clear_google_tokens,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
