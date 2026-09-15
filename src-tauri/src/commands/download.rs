use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command as StdCommand;
use tauri::{AppHandle, Emitter, Manager};
use tokio::process::Command as TokioCommand;

use crate::commands::player::rclone_binary;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadItem {
    pub remote_path: String,
    pub filename: String,
    pub subfolder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgressEvent {
    pub download_id: String,
    pub total_files: usize,
    pub completed_files: usize,
    pub current_file: String,
    pub destination_path: String,
    pub status: String, // "downloading" | "completed" | "error"
    pub error: Option<String>,
}

/// Sanitize individual path segments to prevent directory traversal or invalid characters.
pub fn sanitize_path_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "media".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Default download folder: ~/Downloads/RcloneFlix
pub fn default_download_dir(app: &AppHandle) -> PathBuf {
    let base = app.path().download_dir().unwrap_or_else(|_| {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|h| h.join("Downloads"))
            .unwrap_or_else(std::env::temp_dir)
    });
    base.join("RcloneFlix")
}

/// Resolves the destination directory for a download job.
pub fn resolve_destination(
    app: &AppHandle,
    destination_dir: Option<String>,
    subfolder: Option<&str>,
) -> PathBuf {
    let mut base = if let Some(custom) = destination_dir {
        if !custom.trim().is_empty() {
            PathBuf::from(custom)
        } else {
            default_download_dir(app)
        }
    } else {
        default_download_dir(app)
    };

    if let Some(sub) = subfolder {
        for segment in sub.split(['/', '\\']) {
            let seg = segment.trim();
            if !seg.is_empty() && seg != "." && seg != ".." {
                base.push(sanitize_path_segment(seg));
            }
        }
    }

    base
}

/// Returns the default download directory path as a string.
#[tauri::command]
pub fn get_default_download_dir(app: AppHandle) -> Result<String, String> {
    Ok(default_download_dir(&app).to_string_lossy().into_owned())
}

/// Starts an asynchronous download batch using rclone copyto.
/// Emits "download-progress" events on the Tauri app handle.
#[tauri::command]
pub async fn start_download(
    app: AppHandle,
    config_path: String,
    download_id: String,
    items: Vec<DownloadItem>,
    destination_dir: Option<String>,
) -> Result<String, String> {
    if items.is_empty() {
        return Err("No items provided for download".to_string());
    }

    let first_sub = items.first().and_then(|i| i.subfolder.as_deref());
    let dest_dir = resolve_destination(&app, destination_dir.clone(), first_sub);
    let dest_dir_str = dest_dir.to_string_lossy().into_owned();

    crate::log_info!(
        &app,
        "download",
        "Starting download job {} ({} files) into {}",
        download_id,
        items.len(),
        dest_dir_str
    );

    let app_clone = app.clone();
    let download_id_clone = download_id.clone();
    let dest_dir_clone = dest_dir_str.clone();

    // Spawn async download worker
    tokio::spawn(async move {
        let total_files = items.len();
        let mut completed_files = 0;
        let rclone = rclone_binary(&app_clone);

        for item in items {
            let item_dest_dir = resolve_destination(
                &app_clone,
                destination_dir.clone(),
                item.subfolder.as_deref(),
            );

            if let Err(e) = tokio::fs::create_dir_all(&item_dest_dir).await {
                let err_msg = format!("Failed to create destination directory: {}", e);
                crate::log_error!(&app_clone, "download", "{}", err_msg);
                let _ = app_clone.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: download_id_clone.clone(),
                        total_files,
                        completed_files,
                        current_file: item.filename.clone(),
                        destination_path: dest_dir_clone.clone(),
                        status: "error".to_string(),
                        error: Some(err_msg),
                    },
                );
                return;
            }

            let clean_filename = sanitize_path_segment(&item.filename);
            let local_dest_path = item_dest_dir.join(&clean_filename);

            // Notify downloading current file
            let _ = app_clone.emit(
                "download-progress",
                DownloadProgressEvent {
                    download_id: download_id_clone.clone(),
                    total_files,
                    completed_files,
                    current_file: item.filename.clone(),
                    destination_path: dest_dir_clone.clone(),
                    status: "downloading".to_string(),
                    error: None,
                },
            );

            let output = TokioCommand::new(&rclone)
                .args([
                    "copyto",
                    "--config",
                    &config_path,
                    &item.remote_path,
                    local_dest_path.to_str().unwrap_or(""),
                ])
                .output()
                .await;

            match output {
                Ok(out) if out.status.success() => {
                    completed_files += 1;
                    crate::log_info!(
                        &app_clone,
                        "download",
                        "Downloaded ({}/{}): {}",
                        completed_files,
                        total_files,
                        clean_filename
                    );
                    let _ = app_clone.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: download_id_clone.clone(),
                            total_files,
                            completed_files,
                            current_file: item.filename.clone(),
                            destination_path: dest_dir_clone.clone(),
                            status: if completed_files == total_files {
                                "completed".to_string()
                            } else {
                                "downloading".to_string()
                            },
                            error: None,
                        },
                    );
                }
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    let err_msg = format!("rclone error downloading {}: {}", item.filename, stderr);
                    crate::log_error!(&app_clone, "download", "{}", err_msg);
                    let _ = app_clone.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: download_id_clone.clone(),
                            total_files,
                            completed_files,
                            current_file: item.filename.clone(),
                            destination_path: dest_dir_clone.clone(),
                            status: "error".to_string(),
                            error: Some(err_msg),
                        },
                    );
                    return;
                }
                Err(e) => {
                    let err_msg = format!("Failed to run rclone for {}: {}", item.filename, e);
                    crate::log_error!(&app_clone, "download", "{}", err_msg);
                    let _ = app_clone.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: download_id_clone.clone(),
                            total_files,
                            completed_files,
                            current_file: item.filename.clone(),
                            destination_path: dest_dir_clone.clone(),
                            status: "error".to_string(),
                            error: Some(err_msg),
                        },
                    );
                    return;
                }
            }
        }
    });

    Ok(dest_dir_str)
}

/// Starts an asynchronous download of an entire remote folder using `rclone copy`.
/// Emits "download-progress" events on the Tauri app handle.
#[tauri::command]
pub async fn start_folder_download(
    app: AppHandle,
    config_path: String,
    download_id: String,
    remote_folder_path: String,
    folder_name: String,
    destination_dir: Option<String>,
) -> Result<String, String> {
    let clean_name = sanitize_path_segment(&folder_name);
    let dest_dir = resolve_destination(&app, destination_dir, Some(&clean_name));
    let dest_dir_str = dest_dir.to_string_lossy().into_owned();

    crate::log_info!(
        &app,
        "download",
        "Starting folder download {} for {} into {}",
        download_id,
        remote_folder_path,
        dest_dir_str
    );

    let app_clone = app.clone();
    let download_id_clone = download_id.clone();
    let dest_dir_clone = dest_dir_str.clone();

    tokio::spawn(async move {
        if let Err(e) = tokio::fs::create_dir_all(&dest_dir).await {
            let err_msg = format!("Failed to create destination directory: {}", e);
            crate::log_error!(&app_clone, "download", "{}", err_msg);
            let _ = app_clone.emit(
                "download-progress",
                DownloadProgressEvent {
                    download_id: download_id_clone,
                    total_files: 1,
                    completed_files: 0,
                    current_file: folder_name,
                    destination_path: dest_dir_clone,
                    status: "error".to_string(),
                    error: Some(err_msg),
                },
            );
            return;
        }

        let _ = app_clone.emit(
            "download-progress",
            DownloadProgressEvent {
                download_id: download_id_clone.clone(),
                total_files: 1,
                completed_files: 0,
                current_file: folder_name.clone(),
                destination_path: dest_dir_clone.clone(),
                status: "downloading".to_string(),
                error: None,
            },
        );

        let rclone = rclone_binary(&app_clone);
        let output = TokioCommand::new(&rclone)
            .args([
                "copy",
                "--config",
                &config_path,
                &remote_folder_path,
                &dest_dir_clone,
                "--transfers",
                "4",
                "--checkers",
                "8",
            ])
            .output()
            .await;

        match output {
            Ok(out) if out.status.success() => {
                crate::log_info!(&app_clone, "download", "Completed folder download {}", folder_name);
                let _ = app_clone.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: download_id_clone,
                        total_files: 1,
                        completed_files: 1,
                        current_file: folder_name,
                        destination_path: dest_dir_clone,
                        status: "completed".to_string(),
                        error: None,
                    },
                );
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let err_msg = format!("rclone error downloading folder {}: {}", folder_name, stderr.trim());
                crate::log_error!(&app_clone, "download", "{}", err_msg);
                let _ = app_clone.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: download_id_clone,
                        total_files: 1,
                        completed_files: 0,
                        current_file: folder_name,
                        destination_path: dest_dir_clone,
                        status: "error".to_string(),
                        error: Some(err_msg),
                    },
                );
            }
            Err(e) => {
                let err_msg = format!("Failed running rclone copy for folder: {}", e);
                crate::log_error!(&app_clone, "download", "{}", err_msg);
                let _ = app_clone.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: download_id_clone,
                        total_files: 1,
                        completed_files: 0,
                        current_file: folder_name,
                        destination_path: dest_dir_clone,
                        status: "error".to_string(),
                        error: Some(err_msg),
                    },
                );
            }
        }
    });

    Ok(dest_dir_str)
}

/// Open the download folder in the system file manager.
#[tauri::command]
pub fn open_download_folder(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let folder = if let Some(p) = path {
        if !p.trim().is_empty() {
            PathBuf::from(p)
        } else {
            default_download_dir(&app)
        }
    } else {
        default_download_dir(&app)
    };

    // Ensure the folder exists before attempting to open
    if !folder.exists() {
        let _ = std::fs::create_dir_all(&folder);
    }

    #[cfg(target_os = "linux")]
    {
        StdCommand::new("xdg-open")
            .arg(&folder)
            .spawn()
            .map_err(|e| format!("Failed to open directory: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        StdCommand::new("open")
            .arg(&folder)
            .spawn()
            .map_err(|e| format!("Failed to open directory: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        StdCommand::new("explorer")
            .arg(&folder)
            .spawn()
            .map_err(|e| format!("Failed to open directory: {}", e))?;
    }

    Ok(())
}

/// Quickly check if a downloaded copy of the file already exists locally.
/// Returns Some(absolute_path) if the file exists and has size > 0.
#[tauri::command]
pub fn find_downloaded_file(
    app: AppHandle,
    subfolder: Option<String>,
    filename: String,
) -> Result<Option<String>, String> {
    let dest_dir = resolve_destination(&app, None, subfolder.as_deref());
    let clean_filename = sanitize_path_segment(&filename);
    let target = dest_dir.join(&clean_filename);
    if target.is_file() {
        if let Ok(meta) = std::fs::metadata(&target) {
            if meta.len() > 0 {
                return Ok(Some(target.to_string_lossy().into_owned()));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_path_segment() {
        assert_eq!(sanitize_path_segment("Breaking Bad: Season 1"), "Breaking Bad_ Season 1");
        assert_eq!(sanitize_path_segment("../dangerous/path"), "_dangerous_path");
        assert_eq!(sanitize_path_segment("  Valid Title  "), "Valid Title");
        assert_eq!(sanitize_path_segment("..."), "media");
    }
}
