use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use crate::process_ext::tokio_command;
use tauri::{AppHandle, Manager};

/// Represents a single rclone remote parsed from the config file
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RcloneRemote {
    pub name: String,
    pub remote_type: String,
}

/// Represents a file/directory listed by rclone
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RcloneListItem {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: i64,
    pub mime_type: Option<String>,
    pub mod_time: Option<String>,
}

/// Find the bundled rclone binary path.
/// In development we look on PATH; in production it's bundled as a sidecar.
fn rclone_binary(app: &AppHandle) -> PathBuf {
    // Try to find sidecar first
    let resource_dir = app
        .path()
        .resource_dir()
        .unwrap_or_else(|_| PathBuf::from("."));

    let sidecar = if cfg!(target_os = "windows") {
        resource_dir.join("rclone.exe")
    } else {
        resource_dir.join("rclone")
    };

    if sidecar.exists() {
        return sidecar;
    }

    // Fall back to PATH (useful in dev)
    PathBuf::from("rclone")
}

/// Parse an rclone config file and return the list of remotes.
/// The rclone config format is an INI-style file where section names are remote names
/// and the `type` key gives the remote type.
#[tauri::command]
pub fn parse_rclone_config(
    config_path: String,
) -> Result<Vec<RcloneRemote>, String> {
    let resolved_path = crate::commands::rclone_sync::resolve_config_arg(&config_path)
        .unwrap_or_else(|| config_path.clone());
    let path = Path::new(&resolved_path);
    if !path.exists() {
        return Err(format!("Config file not found: {}", resolved_path));
    }

    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read config: {}", e))?;

    let mut remotes = Vec::new();
    let mut current_section: Option<String> = None;
    let mut current_type: Option<String> = None;

    for line in content.lines() {
        let line = line.trim();

        if line.starts_with('[') && line.ends_with(']') {
            // Save previous section if it had a type
            if let (Some(name), Some(rtype)) = (current_section.take(), current_type.take()) {
                remotes.push(RcloneRemote {
                    name,
                    remote_type: rtype,
                });
            }
            current_section = Some(line[1..line.len() - 1].to_string());
            current_type = None;
        } else if line.starts_with("type") {
            if let Some(value) = line.splitn(2, '=').nth(1) {
                current_type = Some(value.trim().to_string());
            }
        }
    }

    // Don't forget the last section
    if let (Some(name), Some(rtype)) = (current_section, current_type) {
        remotes.push(RcloneRemote {
            name,
            remote_type: rtype,
        });
    }

    Ok(remotes)
}

/// List the contents of a remote path using rclone lsjson
#[tauri::command]
pub async fn list_remote_path(
    app: AppHandle,
    config_path: String,
    remote_path: String,
) -> Result<Vec<RcloneListItem>, String> {
    let rclone = rclone_binary(&app);
    let rclone_settings = crate::commands::store::get_rclone_settings_sync(&app);
    let tps_limit_str = rclone_settings.clean_tps_limit().to_string();
    let tps_burst_str = rclone_settings.clean_tps_limit_burst().to_string();

    let mut cmd = tokio_command(&rclone);
    cmd.arg("lsjson");
    if let Some(cfg) = crate::commands::rclone_sync::resolve_config_arg(&config_path) {
        cmd.args(["--config", &cfg]);
    }
    cmd.args([
        "--tpslimit",
        &tps_limit_str,
        "--tpslimit-burst",
        &tps_burst_str,
        &remote_path,
    ]);
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone: {}. Is rclone installed?", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("rclone error: {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);

    #[derive(Deserialize)]
    struct RcloneJsonItem {
        #[serde(rename = "Name")]
        name: String,
        #[serde(rename = "Path")]
        path: String,
        #[serde(rename = "IsDir")]
        is_dir: bool,
        #[serde(rename = "Size")]
        size: i64,
        #[serde(rename = "MimeType")]
        mime_type: Option<String>,
        #[serde(rename = "ModTime")]
        mod_time: Option<String>,
    }

    let items: Vec<RcloneJsonItem> = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse rclone output: {}", e))?;

    let result = items
        .into_iter()
        .map(|i| RcloneListItem {
            name: i.name,
            path: i.path,
            is_dir: i.is_dir,
            size: i.size,
            mime_type: i.mime_type,
            mod_time: i.mod_time,
        })
        .collect();

    Ok(result)
}

/// Get rclone version string (also validates rclone is available)
#[tauri::command]
pub async fn get_rclone_version(app: AppHandle) -> Result<String, String> {
    let rclone = rclone_binary(&app);

    let output = tokio_command(&rclone)
        .arg("version")
        .output()
        .await
        .map_err(|e| format!("rclone not found: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let first_line = stdout.lines().next().unwrap_or("rclone unknown").to_string();
    Ok(first_line)
}

/// Create a new crypt remote in the user's rclone config file.
/// Executes: rclone config create <remote_name> crypt remote <base_remote_path> password <password> filename_encryption standard directory_name_encryption true --obscure
#[tauri::command]
pub async fn rclone_create_crypt_remote(
    app: AppHandle,
    config_path: String,
    remote_name: String,
    base_remote_path: String,
    password: String,
    password2: Option<String>,
) -> Result<Vec<RcloneRemote>, String> {
    let rclone = rclone_binary(&app);
    let mut cmd = tokio_command(&rclone);
    cmd.args([
        "config",
        "create",
        &remote_name,
        "crypt",
        "remote",
        &base_remote_path,
        "password",
        &password,
        "filename_encryption",
        "standard",
        "directory_name_encryption",
        "true",
        "--obscure",
    ]);

    if let Some(ref p2) = password2 {
        if !p2.trim().is_empty() {
            cmd.args(["password2", p2.trim()]);
        }
    }

    if !config_path.is_empty() && Path::new(&config_path).exists() {
        cmd.args(["--config", &config_path]);
    }

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone config create: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Failed to create crypt remote: {}", stderr.trim()));
    }

    // Return updated list of parsed remotes
    parse_rclone_config(config_path)
}

/// Create a new WebDAV remote in the user's rclone config file (e.g. for Telegram Drive).
/// Executes: rclone config create <remote_name> webdav url <url> vendor other [user <user>] [pass <password>] --obscure
#[tauri::command]
pub async fn rclone_create_webdav_remote(
    app: AppHandle,
    config_path: String,
    remote_name: String,
    url: String,
    vendor: Option<String>,
    user: Option<String>,
    pass: Option<String>,
) -> Result<Vec<RcloneRemote>, String> {
    let rclone = rclone_binary(&app);
    let mut cmd = tokio_command(&rclone);
    let vendor_val = vendor.unwrap_or_else(|| "other".to_string());
    cmd.args([
        "config",
        "create",
        &remote_name,
        "webdav",
        "url",
        &url,
        "vendor",
        &vendor_val,
    ]);

    if let Some(ref u) = user {
        if !u.trim().is_empty() {
            cmd.args(["user", u.trim()]);
        }
    }

    if let Some(ref p) = pass {
        if !p.trim().is_empty() {
            cmd.args(["pass", p.trim(), "--obscure"]);
        }
    }

    if !config_path.is_empty() && Path::new(&config_path).exists() {
        cmd.args(["--config", &config_path]);
    }

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone config create: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Failed to create WebDAV remote: {}", stderr.trim()));
    }

    let effective_path = if !config_path.trim().is_empty() && Path::new(&config_path).exists() {
        config_path
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".config/rclone/rclone.conf").to_string_lossy().to_string()
    } else {
        config_path
    };

    parse_rclone_config(effective_path)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MergeScopedConfigResult {
    pub config_path: String,
    pub remotes: Vec<RcloneRemote>,
}

/// Merges a scoped rclone config snippet into the destination config file.
#[tauri::command]
pub fn rclone_merge_scoped_config(
    config_path: String,
    scoped_content: String,
) -> Result<MergeScopedConfigResult, String> {
    let target_path: PathBuf = if !config_path.trim().is_empty() {
        PathBuf::from(&config_path)
    } else {
        if let Ok(home) = std::env::var("HOME") {
            PathBuf::from(home).join(".config/rclone/rclone.conf")
        } else if let Ok(appdata) = std::env::var("APPDATA") {
            PathBuf::from(appdata).join("rclone/rclone.conf")
        } else {
            PathBuf::from("rclone.conf")
        }
    };

    if let Some(parent) = target_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    // Extract section names from scoped_content to replace any existing or stale sections
    let incoming_sections: std::collections::HashSet<String> = scoped_content
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                Some(trimmed[1..trimmed.len() - 1].trim().to_string())
            } else {
                None
            }
        })
        .collect();

    let mut filtered_content = String::new();
    if target_path.exists() {
        let existing = std::fs::read_to_string(&target_path)
            .map_err(|e| format!("Failed to read config: {}", e))?;
        let mut skipping = false;
        for line in existing.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                let sec = trimmed[1..trimmed.len() - 1].trim();
                skipping = incoming_sections.contains(sec);
            }
            if !skipping {
                filtered_content.push_str(line);
                filtered_content.push('\n');
            }
        }
    }

    let trimmed_existing = filtered_content.trim();
    let mut final_content = if trimmed_existing.is_empty() {
        String::new()
    } else {
        format!("{}\n", trimmed_existing)
    };

    final_content.push_str("\n# --- RcloneFlix Shared Access Pass Remotes ---\n");
    final_content.push_str(&scoped_content);
    final_content.push('\n');

    std::fs::write(&target_path, final_content).map_err(|e| format!("Failed to write config: {}", e))?;
    let remotes = parse_rclone_config(target_path.to_string_lossy().to_string())?;

    Ok(MergeScopedConfigResult {
        config_path: target_path.to_string_lossy().to_string(),
        remotes,
    })
}

/// Removes specified scoped remotes from the config file.
#[tauri::command]
pub fn rclone_remove_scoped_remotes(
    config_path: String,
    remote_names: Vec<String>,
) -> Result<Vec<RcloneRemote>, String> {
    let target_path: PathBuf = if !config_path.trim().is_empty() {
        PathBuf::from(&config_path)
    } else {
        if let Ok(home) = std::env::var("HOME") {
            PathBuf::from(home).join(".config/rclone/rclone.conf")
        } else if let Ok(appdata) = std::env::var("APPDATA") {
            PathBuf::from(appdata).join("rclone/rclone.conf")
        } else {
            PathBuf::from("rclone.conf")
        }
    };

    if !target_path.exists() {
        return Ok(Vec::new());
    }

    let content = std::fs::read_to_string(&target_path).map_err(|e| format!("Failed to read config: {}", e))?;
    let target_set: std::collections::HashSet<String> = remote_names.into_iter().collect();
    let mut new_lines = Vec::new();
    let mut skipping = false;

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            let section = trimmed[1..trimmed.len() - 1].to_string();
            skipping = target_set.contains(&section);
        }
        if !skipping {
            new_lines.push(line);
        }
    }

    let updated = new_lines.join("\n");
    std::fs::write(&target_path, updated).map_err(|e| format!("Failed to write config: {}", e))?;
    parse_rclone_config(target_path.to_string_lossy().to_string())
}

/// Rename or move a file/directory on an rclone remote using rclone moveto
#[tauri::command]
pub async fn rclone_rename_file(
    app: AppHandle,
    config_path: String,
    from_path: String,
    to_path: String,
) -> Result<(), String> {
    if from_path.starts_with("shared_") || to_path.starts_with("shared_") {
        return Err("Permission denied: rename/move operations are forbidden on shared access pass remotes".into());
    }

    let rclone = rclone_binary(&app);
    let rclone_settings = crate::commands::store::get_rclone_settings_sync(&app);
    let tps_limit_str = rclone_settings.clean_tps_limit().to_string();
    let tps_burst_str = rclone_settings.clean_tps_limit_burst().to_string();

    let mut cmd = tokio_command(&rclone);
    cmd.arg("moveto");
    if let Some(cfg) = crate::commands::rclone_sync::resolve_config_arg(&config_path) {
        cmd.args(["--config", &cfg]);
    }
    cmd.args([
        "--tpslimit",
        &tps_limit_str,
        "--tpslimit-burst",
        &tps_burst_str,
        &from_path,
        &to_path,
    ]);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone moveto: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("rclone moveto error: {}", stderr.trim()));
    }
    Ok(())
}

/// Copy a file or directory on an rclone remote using rclone copyto
#[tauri::command]
pub async fn rclone_copy_file(
    app: AppHandle,
    config_path: String,
    from_path: String,
    to_path: String,
) -> Result<(), String> {
    if to_path.starts_with("shared_") {
        return Err("Permission denied: write operations are forbidden on shared access pass remotes".into());
    }

    let rclone = rclone_binary(&app);
    let rclone_settings = crate::commands::store::get_rclone_settings_sync(&app);
    let tps_limit_str = rclone_settings.clean_tps_limit().to_string();
    let tps_burst_str = rclone_settings.clean_tps_limit_burst().to_string();

    let mut cmd = tokio_command(&rclone);
    cmd.arg("copyto");
    if let Some(cfg) = crate::commands::rclone_sync::resolve_config_arg(&config_path) {
        cmd.args(["--config", &cfg]);
    }
    cmd.args([
        "--tpslimit",
        &tps_limit_str,
        "--tpslimit-burst",
        &tps_burst_str,
        &from_path,
        &to_path,
    ]);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone copyto: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("rclone copyto error: {}", stderr.trim()));
    }
    Ok(())
}

/// Delete a file or directory on an rclone remote (deletefile for files, purge for folders)
#[tauri::command]
pub async fn rclone_delete_item(
    app: AppHandle,
    config_path: String,
    remote_path: String,
    is_dir: bool,
) -> Result<(), String> {
    if remote_path.starts_with("shared_") {
        return Err("Permission denied: delete operations are forbidden on shared access pass remotes".into());
    }

    let rclone = rclone_binary(&app);
    let rclone_settings = crate::commands::store::get_rclone_settings_sync(&app);
    let tps_limit_str = rclone_settings.clean_tps_limit().to_string();
    let tps_burst_str = rclone_settings.clean_tps_limit_burst().to_string();

    let mut cmd = tokio_command(&rclone);
    if is_dir {
        cmd.arg("purge");
    } else {
        cmd.arg("deletefile");
    }

    if let Some(cfg) = crate::commands::rclone_sync::resolve_config_arg(&config_path) {
        cmd.args(["--config", &cfg]);
    }
    cmd.args([
        "--tpslimit",
        &tps_limit_str,
        "--tpslimit-burst",
        &tps_burst_str,
        &remote_path,
    ]);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone delete: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("rclone delete error: {}", stderr.trim()));
    }
    Ok(())
}

