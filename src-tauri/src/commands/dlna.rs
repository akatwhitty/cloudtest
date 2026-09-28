use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Mutex;
use tauri::{AppHandle, State};
use crate::process_ext::tokio_command;
use crate::commands::player::rclone_binary;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DlnaStatus {
    pub running: bool,
    pub remote: String,
    pub path: String,
    pub port: u16,
    pub friendly_name: String,
    pub error: Option<String>,
}

impl Default for DlnaStatus {
    fn default() -> Self {
        Self {
            running: false,
            remote: "".to_string(),
            path: "".to_string(),
            port: 8200,
            friendly_name: "RcloneFlix (Xbox & TV)".to_string(),
            error: None,
        }
    }
}

pub struct DlnaManager {
    inner: Arc<Mutex<DlnaState>>,
}

struct DlnaState {
    status: DlnaStatus,
    child: Option<tokio::process::Child>,
}

impl DlnaManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(DlnaState {
                status: DlnaStatus::default(),
                child: None,
            })),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TailscaleStatusResult {
    pub installed: bool,
    pub running: bool,
    pub backend_state: String,
    pub auth_url: Option<String>,
    pub dns_name: Option<String>,
    pub ip: Option<String>,
}

#[tauri::command]
pub async fn get_tailscale_status() -> Result<TailscaleStatusResult, String> {
    let output = match tokio_command("tailscale")
        .args(["status", "--json"])
        .output()
        .await
    {
        Ok(out) => out,
        Err(_) => {
            return Ok(TailscaleStatusResult {
                installed: false,
                running: false,
                backend_state: "NotInstalled".to_string(),
                auth_url: None,
                dns_name: None,
                ip: None,
            });
        }
    };

    let text = String::from_utf8_lossy(&output.stdout);
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
        let backend = val.get("BackendState").and_then(|v| v.as_str()).unwrap_or("Unknown").to_string();
        let running = backend == "Running";
        let auth_url = val.get("AuthURL").and_then(|v| v.as_str()).map(|s| s.to_string());
        let dns = val.get("Self")
            .and_then(|s| s.get("DNSName"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim_end_matches('.').to_string());
        let ip = val.get("TailscaleIPs")
            .and_then(|arr| arr.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        Ok(TailscaleStatusResult {
            installed: true,
            running,
            backend_state: backend,
            auth_url,
            dns_name: dns,
            ip,
        })
    } else {
        Ok(TailscaleStatusResult {
            installed: true,
            running: false,
            backend_state: "ErrorParsing".to_string(),
            auth_url: None,
            dns_name: None,
            ip: None,
        })
    }
}

#[tauri::command]
pub async fn start_dlna_server(
    app: AppHandle,
    manager: State<'_, DlnaManager>,
    config_path: String,
    remote: String,
    path: String,
    port: Option<u16>,
    friendly_name: Option<String>,
) -> Result<DlnaStatus, String> {
    let mut state = manager.inner.lock().await;

    // Stop existing if running
    if let Some(mut child) = state.child.take() {
        let _ = child.kill().await;
    }

    let listen_port = port.unwrap_or(8200);
    let name = friendly_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "RcloneFlix (Xbox & TV)".to_string());

    let rclone_bin = rclone_binary(&app);
    let mut cmd = tokio_command(&rclone_bin);

    let clean_remote = remote.trim_end_matches(':');
    let target = if clean_remote.is_empty() {
        if path.is_empty() {
            return Err("Target path cannot be empty".to_string());
        }
        path.clone()
    } else {
        let clean_path = path.trim_start_matches('/');
        if clean_path.is_empty() {
            format!("{}:", clean_remote)
        } else {
            format!("{}:{}", clean_remote, clean_path)
        }
    };

    cmd.args([
        "serve",
        "dlna",
        &target,
        "--addr",
        &format!("0.0.0.0:{}", listen_port),
        "--name",
        &name,
        "--vfs-cache-mode",
        "writes",
        "--dir-cache-time",
        "5m",
    ]);

    if !config_path.trim().is_empty() && Path::new(&config_path).exists() {
        cmd.args(["--config", config_path.trim()]);
    }

    match cmd.spawn() {
        Ok(child) => {
            state.child = Some(child);
            state.status = DlnaStatus {
                running: true,
                remote: clean_remote.to_string(),
                path: path.clone(),
                port: listen_port,
                friendly_name: name,
                error: None,
            };
            Ok(state.status.clone())
        }
        Err(e) => {
            state.status.running = false;
            state.status.error = Some(e.to_string());
            Err(format!("Failed to start DLNA server: {}", e))
        }
    }
}

#[tauri::command]
pub async fn stop_dlna_server(
    manager: State<'_, DlnaManager>,
) -> Result<DlnaStatus, String> {
    let mut state = manager.inner.lock().await;
    if let Some(mut child) = state.child.take() {
        let _ = child.kill().await;
    }
    state.status.running = false;
    state.status.error = None;
    Ok(state.status.clone())
}

#[tauri::command]
pub async fn get_dlna_status(
    manager: State<'_, DlnaManager>,
) -> Result<DlnaStatus, String> {
    let mut state = manager.inner.lock().await;
    if let Some(ref mut child) = state.child {
        match child.try_wait() {
            Ok(Some(exit_status)) => {
                state.status.running = false;
                state.status.error = Some(format!("Exited with code {:?}", exit_status.code()));
                state.child = None;
            }
            Ok(None) => {
                state.status.running = true;
            }
            Err(e) => {
                state.status.running = false;
                state.status.error = Some(e.to_string());
                state.child = None;
            }
        }
    } else {
        state.status.running = false;
    }
    Ok(state.status.clone())
}
