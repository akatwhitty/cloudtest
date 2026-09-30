use std::path::Path;
use std::process::Command;

/// Extracts an archive (.zip, .rar, .tar, .tar.gz) into destination_dir
#[tauri::command]
pub async fn extract_archive(
    archive_path: String,
    destination_dir: String,
) -> Result<String, String> {
    let archive = Path::new(&archive_path);
    if !archive.exists() {
        return Err(format!("Archive file not found: {}", archive_path));
    }

    let dest = Path::new(&destination_dir);
    if !dest.exists() {
        std::fs::create_dir_all(dest)
            .map_err(|e| format!("Failed to create destination dir: {}", e))?;
    }

    let lower = archive_path.to_lowercase();

    if lower.ends_with(".zip") {
        // Try unzip first
        let unzip_status = Command::new("unzip")
            .args(["-o", "-q", &archive_path, "-d", &destination_dir])
            .status();

        if let Ok(status) = unzip_status {
            if status.success() {
                return Ok(format!("Successfully extracted ZIP to {}", destination_dir));
            }
        }

        // Fallback to python3
        let py_script = format!(
            "import zipfile; zipfile.ZipFile(r'''{}''').extractall(r'''{}''')",
            archive_path, destination_dir
        );
        let py_res = Command::new("python3").args(["-c", &py_script]).output();
        if let Ok(out) = py_res {
            if out.status.success() {
                return Ok(format!("Successfully extracted ZIP via python to {}", destination_dir));
            }
        }

        // Fallback to 7z
        let z_res = Command::new("7z")
            .args(["x", "-y", &archive_path, &format!("-o{}", destination_dir)])
            .output();
        if let Ok(out) = z_res {
            if out.status.success() {
                return Ok(format!("Successfully extracted ZIP via 7z to {}", destination_dir));
            }
        }

        return Err("Failed to extract ZIP archive: no working extraction utility found (unzip, python3, 7z)".into());
    } else if lower.ends_with(".tar") || lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let status = Command::new("tar")
            .args(["-xf", &archive_path, "-C", &destination_dir])
            .status();
        if let Ok(status) = status {
            if status.success() {
                return Ok(format!("Successfully extracted TAR archive to {}", destination_dir));
            }
        }
        return Err("Failed to extract TAR archive".into());
    } else if lower.ends_with(".rar") {
        // Try unrar first
        let unrar_res = Command::new("unrar")
            .args(["x", "-o+", "-y", &archive_path, &format!("{}/", destination_dir)])
            .output();
        if let Ok(out) = unrar_res {
            if out.status.success() {
                return Ok(format!("Successfully extracted RAR to {}", destination_dir));
            }
        }

        // Try 7z
        let z_res = Command::new("7z")
            .args(["x", "-y", &archive_path, &format!("-o{}", destination_dir)])
            .output();
        if let Ok(out) = z_res {
            if out.status.success() {
                return Ok(format!("Successfully extracted RAR via 7z to {}", destination_dir));
            }
        }

        return Err("Failed to extract RAR: please ensure unrar or 7z is installed".into());
    }

    Err(format!("Unsupported archive format: {}", archive_path))
}
