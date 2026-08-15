//! Backup and restore through any configured rclone remote.
//!
//! The Google Drive path needs an OAuth client, a consent screen and a token
//! dance before it can store a single byte. But the user has already given us
//! working credentials for every remote in their rclone config — including
//! Google Drive — so we can just write the backup there with `rclone rcat` and
//! read it back with `rclone cat`. No OAuth, no client id, and it works with
//! whichever of their remotes they prefer.
//!
//! Payloads are gzipped: a 24k-item library is ~12 MB of JSON and roughly a
//! tenth of that compressed, which matters on a slow remote.

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::io::{Read, Write};
use std::process::Stdio;
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;
use tokio::process::Command as TokioCommand;

use crate::commands::player::rclone_binary;

fn gzip(data: &str) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(data.as_bytes())
        .map_err(|e| format!("Compression failed: {}", e))?;
    encoder.finish().map_err(|e| format!("Compression failed: {}", e))
}

fn gunzip(data: &[u8]) -> Result<String, String> {
    let mut out = String::new();
    GzDecoder::new(data)
        .read_to_string(&mut out)
        .map_err(|e| format!("Decompression failed: {}", e))?;
    Ok(out)
}

/// Write `content` to `remote_path` (e.g. "gdrive:RcloneFlix/backup.json.gz").
#[tauri::command]
pub async fn rclone_write_backup(
    app: AppHandle,
    config_path: String,
    remote_path: String,
    content: String,
) -> Result<u64, String> {
    let compressed = gzip(&content)?;
    let size = compressed.len() as u64;
    let rclone = rclone_binary(&app);

    crate::log_info!(
        &app,
        "sync",
        "writing backup to {} ({} bytes raw, {} gzipped)",
        remote_path,
        content.len(),
        size
    );

    let mut child = TokioCommand::new(&rclone)
        .args(["rcat", "--config", &config_path, &remote_path])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start rclone: {}", e))?;

    {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Could not open rclone stdin".to_string())?;
        stdin
            .write_all(&compressed)
            .await
            .map_err(|e| format!("Failed writing backup: {}", e))?;
        stdin
            .shutdown()
            .await
            .map_err(|e| format!("Failed closing backup stream: {}", e))?;
    }

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("rclone rcat failed: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        crate::log_error!(&app, "sync", "rcat failed for {}: {}", remote_path, stderr.trim());
        return Err(format!("rclone error: {}", stderr.trim()));
    }

    Ok(size)
}

/// Read a backup back out of a remote.
#[tauri::command]
pub async fn rclone_read_backup(
    app: AppHandle,
    config_path: String,
    remote_path: String,
) -> Result<String, String> {
    let rclone = rclone_binary(&app);
    crate::log_info!(&app, "sync", "reading backup from {}", remote_path);

    let output = TokioCommand::new(&rclone)
        .args(["cat", "--config", &config_path, &remote_path])
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        crate::log_error!(&app, "sync", "cat failed for {}: {}", remote_path, stderr.trim());
        return Err(format!("rclone error: {}", stderr.trim()));
    }

    // Backups are gzipped, but accept plain JSON so a hand-written or
    // hand-edited file still restores.
    if output.stdout.starts_with(&[0x1f, 0x8b]) {
        gunzip(&output.stdout)
    } else {
        String::from_utf8(output.stdout).map_err(|e| format!("Backup is not valid UTF-8: {}", e))
    }
}

/// Create the destination folder if it doesn't exist yet.
#[tauri::command]
pub async fn rclone_mkdir(
    app: AppHandle,
    config_path: String,
    remote_path: String,
) -> Result<(), String> {
    let rclone = rclone_binary(&app);
    let output = TokioCommand::new(&rclone)
        .args(["mkdir", "--config", &config_path, &remote_path])
        .output()
        .await
        .map_err(|e| format!("Failed to run rclone: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("rclone error: {}", stderr.trim()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{gunzip, gzip};

    #[test]
    fn round_trips_through_gzip() {
        let original = r#"{"items":[1,2,3],"note":"café"}"#;
        let packed = gzip(original).unwrap();
        assert_eq!(gunzip(&packed).unwrap(), original);
    }

    #[test]
    fn compresses_repetitive_json_well() {
        // Backups are highly repetitive, which is the whole reason to gzip.
        let big = r#"{"id":"x","libraryId":"lib1","title":"Track"},"#.repeat(500);
        let packed = gzip(&big).unwrap();
        assert!(
            packed.len() < big.len() / 5,
            "expected >5x compression, got {} from {}",
            packed.len(),
            big.len()
        );
    }

    #[test]
    fn gzip_output_has_the_magic_header() {
        let packed = gzip("hello").unwrap();
        assert_eq!(&packed[..2], &[0x1f, 0x8b]);
    }
}
