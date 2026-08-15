use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

const STORE_PATH: &str = "rcloneflix-keys.json";

#[derive(Debug, Serialize, Deserialize, Default)]
pub struct ApiKeys {
    pub tmdb: String,
    pub theporndb: String,
}

/// Save the rclone config body so it can be included in a Drive backup.
/// Kept out of localStorage — it contains the remotes' OAuth tokens.
#[tauri::command]
pub async fn save_rclone_config_content(app: AppHandle, content: String) -> Result<(), String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open store: {}", e))?;
    store.set("rclone_config_content", serde_json::json!(content));
    store
        .save()
        .map_err(|e| format!("Failed to save store: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn load_rclone_config_content(app: AppHandle) -> Result<String, String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open store: {}", e))?;
    Ok(store
        .get("rclone_config_content")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default())
}

/// Save API keys to the Tauri store
#[tauri::command]
pub async fn save_api_keys(app: AppHandle, keys: ApiKeys) -> Result<(), String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open store: {}", e))?;

    store.set("tmdb_key", serde_json::json!(keys.tmdb));
    store.set("theporndb_key", serde_json::json!(keys.theporndb));

    store
        .save()
        .map_err(|e| format!("Failed to save store: {}", e))?;

    Ok(())
}

/// Load API keys from the Tauri store
#[tauri::command]
pub async fn load_api_keys(app: AppHandle) -> Result<ApiKeys, String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open store: {}", e))?;

    let tmdb = store
        .get("tmdb_key")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default();

    let theporndb = store
        .get("theporndb_key")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default();

    Ok(ApiKeys { tmdb, theporndb })
}
