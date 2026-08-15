//! Poster / artwork cache.
//!
//! Posters used to be fetched straight from the provider CDN on every render.
//! With a library in the tens of thousands that means thousands of live
//! requests, nothing works offline, and scrolling is at the mercy of the
//! network. Images are cached to disk once and served from there afterwards.
//!
//! Files are named by a hash of the source URL, so the same poster is stored
//! once no matter how many items reference it.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("No cache dir: {}", e))?
        .join("artwork");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create artwork dir: {}", e))?;
    Ok(dir)
}

/// Stable filename for a URL. djb2 is plenty here — a collision only costs a
/// wrong thumbnail, and the extension keeps the file recognisable.
fn cache_name(url: &str) -> String {
    let mut hash: u64 = 5381;
    for b in url.bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(b as u64);
    }
    let ext = url
        .rsplit('/')
        .next()
        .and_then(|seg| seg.rsplit_once('.'))
        .map(|(_, e)| e.split(['?', '#']).next().unwrap_or("jpg"))
        .filter(|e| e.len() <= 4 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("jpg");
    format!("{:016x}.{}", hash, ext)
}

/// Return a local path for `url`, downloading it if it isn't cached yet.
/// Returns None when the download fails so callers can fall back to the URL.
#[tauri::command]
pub async fn cache_artwork(app: AppHandle, url: String) -> Result<Option<String>, String> {
    if url.is_empty() || !url.starts_with("http") {
        return Ok(None);
    }

    let dir = cache_dir(&app)?;
    let path = dir.join(cache_name(&url));

    if path.exists() {
        return Ok(Some(path.to_string_lossy().into_owned()));
    }

    let response = match reqwest::get(&url).await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            crate::log_warn!(&app, "artwork", "{} returned {}", url, r.status());
            return Ok(None);
        }
        Err(e) => {
            crate::log_warn!(&app, "artwork", "fetch failed for {}: {}", url, e);
            return Ok(None);
        }
    };

    let bytes = match response.bytes().await {
        Ok(b) => b,
        Err(e) => {
            crate::log_warn!(&app, "artwork", "read failed for {}: {}", url, e);
            return Ok(None);
        }
    };

    // Write to a temp name first so a partial download can never be served.
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("Cannot write artwork: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Cannot finalise artwork: {}", e))?;

    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Look up a cached path without downloading. Used on render so the UI can
/// show a cached poster immediately and only queue a fetch when it's missing.
#[tauri::command]
pub fn cached_artwork_path(app: AppHandle, url: String) -> Result<Option<String>, String> {
    if url.is_empty() {
        return Ok(None);
    }
    let path = cache_dir(&app)?.join(cache_name(&url));
    Ok(if path.exists() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    })
}

#[derive(serde::Serialize)]
pub struct CacheStats {
    pub files: usize,
    pub bytes: u64,
}

#[tauri::command]
pub fn artwork_cache_stats(app: AppHandle) -> Result<CacheStats, String> {
    let dir = cache_dir(&app)?;
    let mut files = 0;
    let mut bytes = 0;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    files += 1;
                    bytes += meta.len();
                }
            }
        }
    }
    Ok(CacheStats { files, bytes })
}

#[tauri::command]
pub fn clear_artwork_cache(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot recreate artwork dir: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::cache_name;

    #[test]
    fn names_are_stable_and_keep_the_extension() {
        let a = cache_name("https://image.tmdb.org/t/p/w342/abc.jpg");
        assert_eq!(a, cache_name("https://image.tmdb.org/t/p/w342/abc.jpg"));
        assert!(a.ends_with(".jpg"));
    }

    #[test]
    fn different_urls_get_different_names() {
        assert_ne!(
            cache_name("https://image.tmdb.org/t/p/w342/a.jpg"),
            cache_name("https://image.tmdb.org/t/p/w342/b.jpg")
        );
    }

    #[test]
    fn odd_urls_fall_back_to_jpg() {
        assert!(cache_name("https://example.com/poster").ends_with(".jpg"));
        assert!(cache_name("https://example.com/a.verylongext").ends_with(".jpg"));
    }
}
