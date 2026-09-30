use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;
use base64::prelude::*;

const STORE_PATH: &str = "rcloneflix-keys.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct KaggleCredentials {
    pub username: String,
    pub key: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KaggleConnectionStatus {
    pub ok: bool,
    pub username: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KaggleTranscodeRequest {
    pub job_id: String,
    pub source_input: String,
    pub dest_remote_folder: String,
    pub delete_original: bool,
    pub output_filename: Option<String>,
    pub crf: Option<u32>,
    pub preset: Option<u32>,
    pub max_height: Option<u32>,
    pub rclone_config_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KaggleTransferRequest {
    pub job_id: String,
    pub operation: String, // "copy" | "move" | "sync"
    pub source: String,
    pub destination: String,
    pub batch_items: Option<Vec<String>>,
    pub transfers: Option<u32>,
    pub checkers: Option<u32>,
    pub drive_server_side_copy: Option<bool>,
    pub dry_run: Option<bool>,
    pub rclone_config_snippet: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KaggleDispatchResult {
    pub job_id: String,
    pub kernel_slug: String,
    pub kernel_ref: String,
    pub url: String,
    pub status: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KaggleKernelStatus {
    pub status: String, // "queued" | "running" | "complete" | "error"
    pub failure_message: Option<String>,
}

/// Look for kaggle.json in user's home folder or ~/.kaggle/
pub fn find_kaggle_json(app: &AppHandle) -> Option<(String, String)> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(home) = app.path().home_dir() {
        candidates.push(home.join("kaggle.json"));
        candidates.push(home.join(".kaggle").join("kaggle.json"));
    }
    if let Some(home_var) = std::env::var_os("HOME") {
        let home = PathBuf::from(home_var);
        candidates.push(home.join("kaggle.json"));
        candidates.push(home.join(".kaggle").join("kaggle.json"));
    }
    candidates.push(PathBuf::from("/home/ashim3000/kaggle.json"));

    for path in candidates {
        if path.is_file() {
            if let Ok(content) = std::fs::read_to_string(&path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    let u = val.get("username").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let k = val.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    if !u.is_empty() && !k.is_empty() {
                        log::info!("[kaggle] Auto-detected credentials for @{} from {}", u, path.display());
                        return Some((u, k));
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn save_kaggle_credentials(
    app: AppHandle,
    credentials: KaggleCredentials,
) -> Result<(), String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open keys store: {}", e))?;

    store.set("kaggle_username", serde_json::json!(credentials.username.trim()));
    store.set("kaggle_key", serde_json::json!(credentials.key.trim()));
    store
        .save()
        .map_err(|e| format!("Failed to save keys store: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn load_kaggle_credentials(app: AppHandle) -> Result<KaggleCredentials, String> {
    let store = app
        .store(STORE_PATH)
        .map_err(|e| format!("Failed to open keys store: {}", e))?;

    let mut username = store
        .get("kaggle_username")
        .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
        .unwrap_or_default();

    let mut key = store
        .get("kaggle_key")
        .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
        .unwrap_or_default();

    // If store credentials are empty, auto-detect from ~/kaggle.json
    if username.is_empty() || key.is_empty() {
        if let Some((u, k)) = find_kaggle_json(&app) {
            username = u.clone();
            key = k.clone();
            store.set("kaggle_username", serde_json::json!(&u));
            store.set("kaggle_key", serde_json::json!(&k));
            let _ = store.save();
        }
    }

    Ok(KaggleCredentials { username, key })
}

#[tauri::command]
pub async fn import_kaggle_json(app: AppHandle) -> Result<KaggleCredentials, String> {
    if let Some((u, k)) = find_kaggle_json(&app) {
        let store = app
            .store(STORE_PATH)
            .map_err(|e| format!("Failed to open keys store: {}", e))?;
        store.set("kaggle_username", serde_json::json!(&u));
        store.set("kaggle_key", serde_json::json!(&k));
        let _ = store.save();
        Ok(KaggleCredentials { username: u, key: k })
    } else {
        Err("No kaggle.json found in ~/kaggle.json or ~/.kaggle/kaggle.json".to_string())
    }
}

#[tauri::command]
pub async fn test_kaggle_connection(
    app: AppHandle,
    username: Option<String>,
    key: Option<String>,
) -> Result<KaggleConnectionStatus, String> {
    // If username/key passed explicitly, test those; otherwise test stored credentials
    let (u, k) = match (username, key) {
        (Some(u), Some(k)) if !u.trim().is_empty() && !k.trim().is_empty() => {
            (u.trim().to_string(), k.trim().to_string())
        }
        _ => {
            let creds = load_kaggle_credentials(app).await?;
            if creds.username.is_empty() || creds.key.is_empty() {
                return Ok(KaggleConnectionStatus {
                    ok: false,
                    username: "".to_string(),
                    message: "No Kaggle credentials configured. Please enter your username and API key, or place kaggle.json in your home folder.".to_string(),
                });
            }
            (creds.username, creds.key)
        }
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let test_url = format!("https://www.kaggle.com/api/v1/kernels/list?user={}&pageSize=1", u);
    let res = client
        .get(&test_url)
        .basic_auth(&u, Some(&k))
        .header("User-Agent", "RcloneFlix-Desktop/0.6")
        .send()
        .await
        .map_err(|e| format!("Failed to connect to Kaggle API: {}", e))?;

    let status = res.status();
    if status.is_success() {
        Ok(KaggleConnectionStatus {
            ok: true,
            username: u.clone(),
            message: format!("Successfully connected to Kaggle as @{}!", u),
        })
    } else if status.as_u16() == 401 {
        Ok(KaggleConnectionStatus {
            ok: false,
            username: u,
            message: "Authentication failed (401). Invalid Kaggle username or API token.".to_string(),
        })
    } else if status.as_u16() == 403 {
        Ok(KaggleConnectionStatus {
            ok: false,
            username: u,
            message: "Access forbidden (403). Phone verification may be required at kaggle.com/settings.".to_string(),
        })
    } else {
        let err_text = res.text().await.unwrap_or_default();
        Ok(KaggleConnectionStatus {
            ok: false,
            username: u,
            message: format!("Kaggle API returned status {}: {}", status, err_text),
        })
    }
}

fn sanitize_slug(input: &str) -> String {
    let mut slug = String::new();
    for c in input.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if c == '-' || c == '_' || c == ' ' {
            if !slug.ends_with('-') {
                slug.push('-');
            }
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("transcode-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs())
    } else if trimmed.len() > 50 {
        trimmed[..50].trim_matches('-').to_string()
    } else {
        trimmed
    }
}

fn sanitize_title(input: &str) -> String {
    let mut title = String::new();
    for c in input.chars() {
        if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' {
            title.push(c);
        }
    }
    let trimmed = title.trim();
    if trimmed.is_empty() {
        format!("Transcode {}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() % 100000)
    } else if trimmed.len() > 45 {
        trimmed[..45].to_string()
    } else {
        trimmed.to_string()
    }
}

fn generate_transcode_script(
    req: &KaggleTranscodeRequest,
    rclone_conf: &str,
) -> String {
    let crf = req.crf.unwrap_or(27);
    let preset = req.preset.unwrap_or(9);
    let max_height = req.max_height.unwrap_or(1080);
    let delete_original = if req.delete_original { "True" } else { "False" };
    let output_name_override = match &req.output_filename {
        Some(s) if !s.trim().is_empty() => format!("\"{}\"", s.trim().replace('"', "\\\"")),
        _ => "None".to_string(),
    };

    let py = format!(
r#"# Auto-generated RcloneFlix Cloud Transcode Worker
import os
import sys
import shutil
import subprocess
import json
import time
from collections import deque
from urllib.parse import unquote, urlparse

print("=" * 65)
print("🚀 RCLONEFLIX KAGGLE CLOUD TRANSCODER INITIALIZING")
print("=" * 65)

# 1. SETUP RCLONE CONFIG
RCLONE_CONFIG_DIR = os.path.expanduser("~/.config/rclone")
os.makedirs(RCLONE_CONFIG_DIR, exist_ok=True)
rclone_conf_path = os.path.join(RCLONE_CONFIG_DIR, "rclone.conf")

RCLONE_CONFIG_DATA = """{rclone_conf}"""

with open(rclone_conf_path, "w") as f:
    f.write(RCLONE_CONFIG_DATA.strip())

if not shutil.which("rclone"):
    print("⚙️ Installing Rclone...")
    subprocess.run("curl -fsSL https://rclone.org/install.sh | bash", shell=True, check=True)
    print("✅ Rclone ready!\n")

# 2. SETUP MODERN FFMPEG WITH SVT-AV1
if not shutil.which("ffmpeg") or not shutil.which("ffprobe") or "libsvtav1" not in subprocess.getoutput("ffmpeg -encoders"):
    print("⚙️ Installing modern FFmpeg with SVT-AV1...")
    install_cmd = "wget -q https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz && tar -xf ffmpeg-master-latest-linux64-gpl.tar.xz && cp ffmpeg-master-latest-linux64-gpl/bin/ffmpeg ffmpeg-master-latest-linux64-gpl/bin/ffprobe /usr/local/bin/ && rm -rf ffmpeg-master-latest-linux64-gpl*"
    subprocess.run(install_cmd, shell=True, check=True)
    print("✅ Modern FFmpeg ready!\n")

# 3. SETTINGS
SOURCE_INPUT = r"""{source_input}"""
DEST_REMOTE_FOLDER = r"""{dest_remote_folder}"""
DELETE_ORIGINAL_ON_SUCCESS = {delete_original}
OUTPUT_NAME_OVERRIDE = {output_name_override}
CRF = {crf}
PRESET = {preset}
MAX_HEIGHT = {max_height}

work_dir = "/kaggle/working" if os.path.exists("/kaggle/working") else "."
source_str = SOURCE_INPUT.strip()
is_cloud_remote_source = ":" in source_str and not (source_str.startswith("http://") or source_str.startswith("https://"))

if is_cloud_remote_source:
    source_basename = os.path.basename(source_str)
    name, ext = os.path.splitext(source_basename)
    output_filename = OUTPUT_NAME_OVERRIDE if OUTPUT_NAME_OVERRIDE else f"{{name}}_AV1.mp4"
    if not output_filename.lower().endswith(".mp4"):
        output_filename = f"{{output_filename}}_AV1.mp4"
    local_temp_input = os.path.join(work_dir, f"temp_input{{ext}}")
    local_temp_output = os.path.join(work_dir, output_filename)

    print("=" * 65)
    print("📦 SOURCE IS CLOUD REMOTE FILE")
    print(f"☁️ Remote Source:      {{source_str}}")
    print(f"📥 Fast Staging Pull:  {{local_temp_input}}")
    print(f"💾 Staging Output:     {{local_temp_output}}")
    print(f"🔒 Final Destination:  {{DEST_REMOTE_FOLDER}}/{{output_filename}}")
    print(f"🗑️ Delete Original:    {{DELETE_ORIGINAL_ON_SUCCESS}}")
    print("=" * 65 + "\n")

    print(f"⚡ Downloading source file from remote to Kaggle...")
    pull_cmd = ["rclone", "copyto", source_str, local_temp_input, "-P", "--timeout", "120s"]
    pull_res = subprocess.run(pull_cmd)
    if pull_res.returncode != 0:
        print(f"❌ Failed to download source file from remote (code {{pull_res.returncode}})")
        sys.exit(pull_res.returncode)

    ffmpeg_input = local_temp_input
    ffmpeg_reconnect_flags = []
else:
    path = urlparse(source_str).path
    raw_filename = os.path.basename(unquote(path))
    if not raw_filename or "." not in raw_filename:
        raw_filename = "video_output.mp4"
    name, _ = os.path.splitext(raw_filename)
    output_filename = OUTPUT_NAME_OVERRIDE if OUTPUT_NAME_OVERRIDE else f"{{name}}_AV1.mp4"
    if not output_filename.lower().endswith(".mp4"):
        output_filename = f"{{output_filename}}_AV1.mp4"
    local_temp_input = None
    local_temp_output = os.path.join(work_dir, output_filename)

    print("=" * 65)
    print("🌐 SOURCE IS DIRECT STREAM URL")
    print(f"📄 Source File:       {{raw_filename}}")
    print(f"💾 Staging Output:    {{local_temp_output}}")
    print(f"🔒 Final Destination: {{DEST_REMOTE_FOLDER}}/{{output_filename}}")
    print("=" * 65 + "\n")

    ffmpeg_input = source_str
    ffmpeg_reconnect_flags = [
        "-reconnect", "1",
        "-reconnect_at_eof", "1",
        "-reconnect_streamed", "1",
        "-reconnect_delay_max", "5"
    ]

# 4. PROBE STREAMS
print("🔍 Probing input with ffprobe...")
probe_cmd = [
    "ffprobe", "-v", "error",
    "-show_entries", "stream=codec_name,codec_type",
    "-of", "json",
    ffmpeg_input
]
probe_res = subprocess.run(probe_cmd, capture_output=True, text=True)
audio_codec = ""
sub_codec = ""
try:
    data = json.loads(probe_res.stdout)
    for s in data.get("streams", []):
        ctype = s.get("codec_type")
        cname = s.get("codec_name", "").lower()
        if ctype == "audio" and not audio_codec:
            audio_codec = cname
        elif ctype == "subtitle" and not sub_codec:
            sub_codec = cname
except Exception:
    pass

browser_safe_audio = ["aac", "mp3", "opus", "flac"]
if audio_codec in browser_safe_audio:
    print(f"🎵 Audio: '{{audio_codec}}' (Compatible - copying stream)")
    audio_flags = ["-c:a", "copy"]
else:
    print(f"🎵 Audio: '{{audio_codec or 'unknown'}}' (Converting to AAC 256k)")
    audio_flags = ["-c:a", "aac", "-b:a", "256k"]

sub_flags = []
if sub_codec:
    if sub_codec in ["mov_text", "subrip", "srt", "ass"]:
        print(f"💬 Subtitle: '{{sub_codec}}' (Converting to MP4 mov_text)")
        sub_flags = ["-map", "0:s:0?", "-c:s", "mov_text"]
    else:
        print(f"⚠️ Subtitle: '{{sub_codec}}' is bitmap - skipping for MP4 container")
else:
    print("💬 No subtitle stream detected.")

# 5. TRANSCODE
scale_filter = f"scale=-2:'trunc(min({{MAX_HEIGHT}},ih)/2)*2'"
print(f"\n🚀 Starting SVT-AV1 Transcode (Preset {{PRESET}}, CRF {{CRF}}, MaxHeight {{MAX_HEIGHT}}p)...")

cmd = [
    "ffmpeg", "-y"
] + ffmpeg_reconnect_flags + [
    "-i", ffmpeg_input,
    "-map", "0:v:0?",
    "-map", "0:a?",
    "-vf", scale_filter,
    "-c:v", "libsvtav1",
    "-preset", str(PRESET),
    "-crf", str(CRF)
] + audio_flags + sub_flags + [
    "-movflags", "+faststart",
    local_temp_output
]

start_t = time.time()
process = subprocess.Popen(cmd, stderr=subprocess.PIPE, universal_newlines=True)
err_log = deque(maxlen=30)

for line in process.stderr:
    err_log.append(line)
    if "frame=" in line or "time=" in line or "speed=" in line:
        print(line.strip())

process.wait()

if local_temp_input and os.path.exists(local_temp_input):
    os.remove(local_temp_input)

if process.returncode != 0:
    print(f"\n❌ Transcode failed with return code {{process.returncode}}")
    print("".join(err_log))
    sys.exit(process.returncode)

elapsed = round(time.time() - start_t, 1)
print(f"\n✅ Transcode Complete in {{elapsed}}s! Output size: {{round(os.path.getsize(local_temp_output)/(1024*1024), 2)}} MB")

# 6. UPLOAD TO DESTINATION REMOTE
dest_folder = DEST_REMOTE_FOLDER.rstrip("/") + "/"
print(f"🔒 Transferring to {{dest_folder}} via Rclone...")
upload_cmd = [
    "rclone", "move",
    local_temp_output,
    dest_folder,
    "-P",
    "--transfers", "2",
    "--checkers", "4",
    "--retries", "5",
    "--low-level-retries", "10",
    "--timeout", "120s"
]
upload_res = subprocess.run(upload_cmd)

if upload_res.returncode == 0:
    print(f"🎉 Successfully uploaded to {{dest_folder}}{{output_filename}}")
    if is_cloud_remote_source and DELETE_ORIGINAL_ON_SUCCESS:
        print(f"🗑️ Deleting source original: {{source_str}}...")
        del_cmd = ["rclone", "delete", source_str]
        del_res = subprocess.run(del_cmd)
        if del_res.returncode == 0:
            print(f"✅ Original file deleted from source remote (cloud space freed)!")
        else:
            print(f"⚠️ Failed to delete original file (code {{del_res.returncode}})")
else:
    print(f"❌ Rclone upload failed with code {{upload_res.returncode}}")
    sys.exit(upload_res.returncode)
"#,
        rclone_conf = rclone_conf.trim(),
        source_input = req.source_input.trim(),
        dest_remote_folder = req.dest_remote_folder.trim(),
        delete_original = delete_original,
        output_name_override = output_name_override,
        crf = crf,
        preset = preset,
        max_height = max_height
    );

    py
}

pub fn resolve_rclone_config_content(app: &AppHandle, snippet: Option<&str>) -> Result<String, String> {
    if let Some(s) = snippet {
        if !s.trim().is_empty() {
            return Ok(s.trim().to_string());
        }
    }
    // Check custom or default rclone.conf path on disk first (e.g. ~/rclone (2).conf)
    if let Some(cfg_path) = crate::commands::rclone_sync::resolve_config_arg("") {
        if let Ok(content) = std::fs::read_to_string(&cfg_path) {
            if !content.trim().is_empty() {
                return Ok(content);
            }
        }
    }
    // Fall back to stored content in rcloneflix-keys.json
    let store = app.store(STORE_PATH).map_err(|e| e.to_string())?;
    Ok(store
        .get("rclone_config_content")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default())
}

#[tauri::command]
pub async fn dispatch_kaggle_transcode(
    app: AppHandle,
    req: KaggleTranscodeRequest,
) -> Result<KaggleDispatchResult, String> {
    let creds = load_kaggle_credentials(app.clone()).await?;
    if creds.username.is_empty() || creds.key.is_empty() {
        return Err("Kaggle credentials not configured. Please set them in Settings -> Cloud Transcoder.".to_string());
    }

    let rclone_conf = resolve_rclone_config_content(&app, req.rclone_config_snippet.as_deref())?;

    let slug_suffix = sanitize_slug(&req.job_id);
    let title_source = req.output_filename.as_deref().unwrap_or(&slug_suffix);
    let new_title = format!("Transcode {}", sanitize_title(title_source));
    let derived_slug = sanitize_slug(&new_title);
    let kernel_slug = derived_slug.clone();
    let kernel_id = format!("{}/{}", creds.username, kernel_slug);

    let python_code = generate_transcode_script(&req, &rclone_conf);

    let payload = serde_json::json!({
        "slug": kernel_id,
        "newTitle": new_title,
        "text": python_code,
        "language": "python",
        "kernelType": "script",
        "isPrivate": true,
        "enableGpu": false,
        "enableInternet": true
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let res = client
        .post("https://www.kaggle.com/api/v1/kernels/push")
        .basic_auth(&creds.username, Some(&creds.key))
        .header("User-Agent", "RcloneFlix-Desktop/0.6")
        .header("Content-Type", "application/json")
        .body(payload_str)
        .send()
        .await
        .map_err(|e| format!("Failed to push kernel to Kaggle: {}", e))?;

    let status = res.status();
    let resp_text = res.text().await.unwrap_or_default();

    if status.is_success() {
        let mut final_slug = kernel_slug.clone();
        let mut final_ref = kernel_id.clone();
        let mut final_url = format!("https://www.kaggle.com/code/{}/{}", creds.username, kernel_slug);

        if let Ok(body) = serde_json::from_str::<serde_json::Value>(&resp_text) {
            if let Some(err) = body.get("error").and_then(|v| v.as_str()) {
                if !err.is_empty() {
                    return Err(format!("Kaggle rejected kernel push: {}", err));
                }
            }
            if let Some(r) = body.get("ref").and_then(|v| v.as_str()) {
                if !r.trim().is_empty() {
                    final_ref = r.trim().to_string();
                    if let Some((_, s)) = r.split_once('/') {
                        final_slug = s.trim().to_string();
                    } else {
                        final_slug = r.trim().to_string();
                    }
                }
            }
            if let Some(u) = body.get("url").and_then(|v| v.as_str()) {
                if !u.trim().is_empty() {
                    final_url = u.trim().to_string();
                }
            }
        }

        log::info!(
            "[kaggle] Successfully dispatched kernel: ref={}, slug={}, url={}",
            final_ref, final_slug, final_url
        );

        Ok(KaggleDispatchResult {
            job_id: req.job_id,
            kernel_slug: final_slug,
            kernel_ref: final_ref,
            url: final_url,
            status: "queued".to_string(),
        })
    } else {
        Err(format!("Kaggle push failed ({}): {}", status, resp_text))
    }
}

fn generate_transfer_script(
    req: &KaggleTransferRequest,
    rclone_conf: &str,
) -> String {
    let b64_conf = BASE64_STANDARD.encode(rclone_conf.trim().as_bytes());

    let operation = match req.operation.to_lowercase().trim() {
        "move" => "move",
        "sync" => "sync",
        _ => "copy",
    };

    let transfers = req.transfers.unwrap_or(4);
    let checkers = req.checkers.unwrap_or(8);
    let drive_server_side = if req.drive_server_side_copy.unwrap_or(true) { "True" } else { "False" };
    let dry_run = if req.dry_run.unwrap_or(false) { "True" } else { "False" };

    // Format filter rules if batch items provided
    let filter_setup = if let Some(items) = &req.batch_items {
        if !items.is_empty() {
            let mut filter_text = String::new();
            for item in items {
                let trimmed = item.trim().trim_start_matches('/');
                if !trimmed.is_empty() {
                    filter_text.push_str(&format!("+ /{trimmed}\n+ /{trimmed}/**\n"));
                }
            }
            filter_text.push_str("- *\n");
            let b64_filter = BASE64_STANDARD.encode(filter_text.as_bytes());
            format!(
                r#"filter_path = os.path.expanduser("~/transfer_filter.txt")
FILTER_DATA = base64.b64decode("""{b64_filter}""").decode("utf-8")
with open(filter_path, "w", encoding="utf-8") as f:
    f.write(FILTER_DATA)
cmd.extend(["--filter-from", filter_path])
print(f"📋 Applying batch filter with {count} item rules from {{filter_path}}")"#,
                b64_filter = b64_filter,
                count = items.len()
            )
        } else {
            "# No batch filter needed - full source path transfer".to_string()
        }
    } else {
        "# No batch filter needed - full source path transfer".to_string()
    };

    format!(
r#"# Auto-generated RcloneFlix Cloud-to-Cloud Transfer Worker
import os
import sys
import shutil
import subprocess
import time
import base64

# Force line-buffering so stdout arrives in Kaggle execution logs in real time
try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

print("=" * 65)
print("🚀 RCLONEFLIX KAGGLE CLOUD TRANSFER WORKER INITIALIZING")
print("=" * 65)

# 1. SETUP RCLONE CONFIG
RCLONE_CONFIG_DIR = os.path.expanduser("~/.config/rclone")
os.makedirs(RCLONE_CONFIG_DIR, exist_ok=True)
rclone_conf_path = os.path.join(RCLONE_CONFIG_DIR, "rclone.conf")

RCLONE_CONFIG_DATA = base64.b64decode("""{b64_conf}""").decode("utf-8")
with open(rclone_conf_path, "w", encoding="utf-8") as f:
    f.write(RCLONE_CONFIG_DATA.strip())

if not shutil.which("rclone"):
    print("⚙️ Installing Rclone...")
    subprocess.run("curl -fsSL https://rclone.org/install.sh | bash", shell=True, check=True)
    print("✅ Rclone ready!\n")
else:
    print("✅ Rclone already available.\n")

try:
    subprocess.run(["rclone", "version"], check=True)
except Exception:
    pass

# 2. SETUP PARAMETERS
OPERATION = "{operation}"
SOURCE = r"""{source}"""
DESTINATION = r"""{destination}"""
TRANSFERS = {transfers}
CHECKERS = {checkers}
DRIVE_SERVER_SIDE = {drive_server_side}
DRY_RUN = {dry_run}

print("\n" + "=" * 65)
print(f"📦 OPERATION:       {{OPERATION.upper()}}")
print(f"☁️ SOURCE:          {{SOURCE}}")
print(f"🎯 DESTINATION:     {{DESTINATION}}")
print(f"⚡ TRANSFERS:       {{TRANSFERS}} parallel streams")
print(f"🔍 CHECKERS:        {{CHECKERS}} parallel checkers")
print(f"🚀 DRIVE SSR COPY:  {{DRIVE_SERVER_SIDE}}")
print(f"🧪 DRY RUN:         {{DRY_RUN}}")
print("=" * 65 + "\n")

cmd = [
    "rclone", OPERATION,
    SOURCE,
    DESTINATION,
    "-P",
    "--stats", "5s",
    "--transfers", str(TRANSFERS),
    "--checkers", str(CHECKERS),
    "--buffer-size", "64M",
    "--retries", "3",
    "--low-level-retries", "10",
]

if DRIVE_SERVER_SIDE:
    cmd.append("--server-side-across-configs")

if DRY_RUN:
    cmd.append("--dry-run")

{filter_setup}

print("▶️ Executing Rclone command:")
print(" ".join(f'\"{{c}}\"' if " " in c else c for c in cmd) + "\n")

start_t = time.time()
process = subprocess.Popen(
    cmd,
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    text=True,
    bufsize=1
)

for line in process.stdout:
    print(line, end="", flush=True)

process.wait()
elapsed = round(time.time() - start_t, 1)

if process.returncode == 0:
    print(f"\n🎉 Cloud Transfer completed successfully in {{elapsed}}s!")
    sys.exit(0)
else:
    print(f"\n❌ Cloud Transfer exited with code {{process.returncode}} after {{elapsed}}s")
    sys.exit(process.returncode)
"#,
        b64_conf = b64_conf,
        operation = operation,
        source = req.source.trim(),
        destination = req.destination.trim(),
        transfers = transfers,
        checkers = checkers,
        drive_server_side = drive_server_side,
        dry_run = dry_run,
        filter_setup = filter_setup,
    )
}

#[tauri::command]
pub async fn dispatch_kaggle_transfer(
    app: AppHandle,
    req: KaggleTransferRequest,
) -> Result<KaggleDispatchResult, String> {
    let creds = load_kaggle_credentials(app.clone()).await?;
    if creds.username.is_empty() || creds.key.is_empty() {
        return Err("Kaggle credentials not configured. Please set them in Settings -> Cloud Transcoder / Transfers.".to_string());
    }

    let rclone_conf = resolve_rclone_config_content(&app, req.rclone_config_snippet.as_deref())?;
    if rclone_conf.trim().is_empty() {
        return Err("No active rclone configuration found. Please verify your rclone.conf in Settings.".to_string());
    }

    let slug_suffix = sanitize_slug(&req.job_id);
    let op_upper = req.operation.to_uppercase();
    let new_title = format!("Cloud {} {}", op_upper, sanitize_title(&slug_suffix));
    let derived_slug = sanitize_slug(&new_title);
    let kernel_slug = derived_slug.clone();
    let kernel_id = format!("{}/{}", creds.username, kernel_slug);

    let python_code = generate_transfer_script(&req, &rclone_conf);

    let payload = serde_json::json!({
        "slug": kernel_id,
        "newTitle": new_title,
        "text": python_code,
        "language": "python",
        "kernelType": "script",
        "isPrivate": true,
        "enableGpu": false,
        "enableInternet": true
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let res = client
        .post("https://www.kaggle.com/api/v1/kernels/push")
        .basic_auth(&creds.username, Some(&creds.key))
        .header("User-Agent", "RcloneFlix-Desktop/0.8")
        .header("Content-Type", "application/json")
        .body(payload_str)
        .send()
        .await
        .map_err(|e| format!("Failed to push transfer kernel to Kaggle: {}", e))?;

    let status = res.status();
    let resp_text = res.text().await.unwrap_or_default();

    if status.is_success() {
        let mut final_slug = kernel_slug.clone();
        let mut final_ref = kernel_id.clone();
        let mut final_url = format!("https://www.kaggle.com/code/{}/{}", creds.username, kernel_slug);

        if let Ok(body) = serde_json::from_str::<serde_json::Value>(&resp_text) {
            if let Some(err) = body.get("error").and_then(|v| v.as_str()) {
                if !err.is_empty() {
                    return Err(format!("Kaggle rejected transfer kernel push: {}", err));
                }
            }
            if let Some(r) = body.get("ref").and_then(|v| v.as_str()) {
                if !r.trim().is_empty() {
                    final_ref = r.trim().to_string();
                    if let Some((_, s)) = r.split_once('/') {
                        final_slug = s.trim().to_string();
                    } else {
                        final_slug = r.trim().to_string();
                    }
                }
            }
            if let Some(u) = body.get("url").and_then(|v| v.as_str()) {
                if !u.trim().is_empty() {
                    final_url = u.trim().to_string();
                }
            }
        }

        log::info!(
            "[kaggle] Successfully dispatched transfer kernel: ref={}, slug={}, url={}",
            final_ref, final_slug, final_url
        );

        Ok(KaggleDispatchResult {
            job_id: req.job_id,
            kernel_slug: final_slug,
            kernel_ref: final_ref,
            url: final_url,
            status: "queued".to_string(),
        })
    } else {
        Err(format!("Kaggle transfer push failed ({}): {}", status, resp_text))
    }
}

#[tauri::command]
pub async fn get_kaggle_transcode_status(
    app: AppHandle,
    kernel_slug: String,
) -> Result<KaggleKernelStatus, String> {
    let creds = load_kaggle_credentials(app).await?;
    if creds.username.is_empty() || creds.key.is_empty() {
        return Err("Kaggle credentials not configured.".to_string());
    }

    let (user, slug) = if let Some((u, s)) = kernel_slug.split_once('/') {
        (u.to_string(), s.to_string())
    } else {
        (creds.username.clone(), kernel_slug)
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let url = format!(
        "https://www.kaggle.com/api/v1/kernels/status?userName={}&kernelSlug={}",
        user, slug
    );
    let res = client
        .get(&url)
        .basic_auth(&creds.username, Some(&creds.key))
        .header("User-Agent", "RcloneFlix-Desktop/0.6")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch kernel status: {}", e))?;

    let status_code = res.status();
    if !status_code.is_success() {
        let err_text = res.text().await.unwrap_or_default();
        return Err(format!("Kaggle status error ({}): {}", status_code, err_text));
    }

    let resp_text = res
        .text()
        .await
        .map_err(|e| format!("Failed to read status response text: {}", e))?;

    let body: serde_json::Value = serde_json::from_str(&resp_text)
        .map_err(|e| format!("Failed to parse status response JSON: {}", e))?;

    let raw_status = body
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_lowercase();

    let failure_message = body
        .get("failureMessage")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    Ok(KaggleKernelStatus {
        status: raw_status,
        failure_message,
    })
}

#[tauri::command]
pub async fn get_kaggle_transcode_output(
    app: AppHandle,
    kernel_slug: String,
) -> Result<String, String> {
    let creds = load_kaggle_credentials(app).await?;
    if creds.username.is_empty() || creds.key.is_empty() {
        return Err("Kaggle credentials not configured.".to_string());
    }

    let (user, slug) = if let Some((u, s)) = kernel_slug.split_once('/') {
        (u.to_string(), s.to_string())
    } else {
        (creds.username.clone(), kernel_slug)
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let url = format!(
        "https://www.kaggle.com/api/v1/kernels/output?userName={}&kernelSlug={}",
        user, slug
    );
    let res = client
        .get(&url)
        .basic_auth(&creds.username, Some(&creds.key))
        .header("User-Agent", "RcloneFlix-Desktop/0.6")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch kernel output: {}", e))?;

    let status_code = res.status();
    if !status_code.is_success() {
        let err_text = res.text().await.unwrap_or_default();
        return Err(format!("Kaggle output error ({}): {}", status_code, err_text));
    }

    let resp_text = res
        .text()
        .await
        .map_err(|e| format!("Failed to read output response text: {}", e))?;

    let body: serde_json::Value = serde_json::from_str(&resp_text)
        .map_err(|e| format!("Failed to parse output response JSON: {}", e))?;

    let log = body
        .get("log")
        .or_else(|| body.get("logNullable"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    Ok(log)
}
