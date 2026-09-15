use regex::Regex;
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebStreamInfo {
    pub original_url: String,
    pub direct_stream_url: Option<String>,
    pub raw_title: String,
    pub clean_title: String,
    pub description: Option<String>,
    pub poster_url: Option<String>,
    pub provider: String,
    pub is_direct_media: bool,
    pub media_type: String,
    pub year: Option<u32>,
    pub format: Option<String>,
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))
}

/// Clean up scraped title: remove bracketed tags, release scene codes, site watermarks.
pub fn clean_scraped_title(raw: &str) -> (String, Option<u32>) {
    let mut title = raw.trim().to_string();

    // 1. Remove file extension at end first
    let ext_re = Regex::new(r"(?i)\.(mp4|mkv|avi|webm|mov|flv|ts|m4v)$").unwrap();
    title = ext_re.replace(&title, "").to_string();

    // 2. Strip site watermarks like "Watch <Title> Online Free | SiteName"
    if let Some(idx) = title.find(" | ") {
        title = title[..idx].trim().to_string();
    }
    if let Some(idx) = title.find(" — ") {
        title = title[..idx].trim().to_string();
    }

    // Strip leading "Watch "
    if title.to_lowercase().starts_with("watch ") {
        title = title[6..].trim().to_string();
    }

    // 3. Replace dots/underscores if used as separators
    let dot_count = title.matches('.').count();
    let space_count = title.matches(' ').count();
    if dot_count > 1 || space_count <= 1 {
        title = title.replace('.', " ");
    }
    title = title.replace('_', " ");

    // 4. Extract year and remove it from title
    let year_re = Regex::new(r"[\(\[\s](19\d{2}|20\d{2})[\)\]\s]?").unwrap();
    let mut year = None;
    if let Some(cap) = year_re.captures(&title) {
        if let Some(m) = cap.get(1) {
            year = m.as_str().parse::<u32>().ok();
        }
    }
    if year.is_some() {
        let year_strip_re = Regex::new(r"[\(\[]?(19\d{2}|20\d{2})[\)\]]?").unwrap();
        title = year_strip_re.replace_all(&title, " ").to_string();
    }

    // 5. Strip common release tags and watermarks
    let junk_patterns = [
        r"(?i)\b(1080p|720p|480p|2160p|4k|uhd)\b",
        r"(?i)\b(bluray|blu-ray|bdrip|brrip|web-dl|webrip|web|hdrip|dvdrip|hdtv)\b",
        r"(?i)\b(x264|x265|h264|h265|hevc|av1|xvid|divx)\b",
        r"(?i)\b(aac|ac3|eac3|dts|dts-hd|truehd|atmos|mp3|dd5\.1|ddp5\.1)\b",
        r"(?i)\b(remux|repack|proper|unrated|extended|directors cut)\b",
        r"(?i)\b(rarbg|yify|yts|eztv|ettv|tgx|galaxyrg|psa|qxr|sparks)\b",
        r"(?i)\b(moviebite|miruro|streamtape|doodstream|clicknupload)\b",
        r"(?i)\b(online free|free stream|full movie)\b",
        r"\[.*?\]",
        r"\(.*?\)",
    ];

    for pat in &junk_patterns {
        if let Ok(re) = Regex::new(pat) {
            title = re.replace_all(&title, " ").to_string();
        }
    }

    // 6. Clean up trailing or orphaned punctuation/delimiters like "-", "–", ":"
    let punct_re = Regex::new(r"[\s\-_–|:]+$").unwrap();
    title = punct_re.replace(&title, "").to_string();

    let prefix_re = Regex::new(r"^[\s\-_–|:]+").unwrap();
    title = prefix_re.replace(&title, "").to_string();

    // 7. Collapse multiple spaces
    let space_re = Regex::new(r"\s+").unwrap();
    let cleaned = space_re.replace_all(&title, " ").trim().to_string();

    (if cleaned.is_empty() { raw.to_string() } else { cleaned }, year)
}

fn detect_media_type(title: &str, url: &str, content_type: &str) -> String {
    let lower_title = title.to_lowercase();
    let lower_url = url.to_lowercase();
    let lower_ct = content_type.to_lowercase();

    if lower_ct.starts_with("audio/") || lower_url.ends_with(".mp3") || lower_url.ends_with(".flac") || lower_url.ends_with(".m4a") {
        return "music".to_string();
    }

    let adult_tokens = ["adult", "xxx", "porn", "hentai", "jav", "erotic", "nsfw"];
    if adult_tokens.iter().any(|&tok| lower_title.contains(tok) || lower_url.contains(tok)) {
        return "adult".to_string();
    }

    let tv_re = Regex::new(r"(?i)\b(s\d{1,2}e\d{1,2}|season\s*\d+|episode\s*\d+)\b").unwrap();
    if tv_re.is_match(&lower_title) || tv_re.is_match(&lower_url) {
        return "tv".to_string();
    }

    "movies".to_string()
}

fn is_direct_media_url(url: &str) -> bool {
    let clean = url.split('?').next().unwrap_or(url).to_lowercase();
    clean.ends_with(".mp4")
        || clean.ends_with(".mkv")
        || clean.ends_with(".webm")
        || clean.ends_with(".m3u8")
        || clean.ends_with(".mpd")
        || clean.ends_with(".avi")
        || clean.ends_with(".mov")
        || clean.ends_with(".flv")
        || clean.ends_with(".ts")
        || clean.ends_with(".mp3")
        || clean.ends_with(".m4a")
        || clean.ends_with(".aac")
        || clean.ends_with(".flac")
}

/// Fetch web stream info and metadata from any video link, streaming page, or tube URL.
#[tauri::command]
pub async fn fetch_web_stream_info(url: String) -> Result<WebStreamInfo, String> {
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return Err("URL is empty".to_string());
    }

    let client = build_client()?;

    // 1. Direct Media Link Check (e.g. .mp4, .m3u8, .mkv)
    if is_direct_media_url(&trimmed) {
        let filename = trimmed
            .split('?')
            .next()
            .unwrap_or(&trimmed)
            .split('/')
            .filter(|s| !s.is_empty())
            .last()
            .unwrap_or("Stream")
            .to_string();

        let ext = filename.split('.').last().unwrap_or("mp4").to_lowercase();
        let (clean_title, year) = clean_scraped_title(&filename);
        let media_type = detect_media_type(&clean_title, &trimmed, "");

        return Ok(WebStreamInfo {
            original_url: trimmed.clone(),
            direct_stream_url: Some(trimmed),
            raw_title: filename,
            clean_title,
            description: None,
            poster_url: None,
            provider: if ext == "m3u8" { "HLS Stream".into() } else { "Direct Stream".into() },
            is_direct_media: true,
            media_type,
            year,
            format: Some(ext),
        });
    }

    // 2. Archive.org Link Check
    if trimmed.contains("archive.org/details/") {
        let identifier = trimmed
            .split("archive.org/details/")
            .nth(1)
            .unwrap_or("")
            .split('/')
            .next()
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("");

        if !identifier.is_empty() {
            let meta_url = format!("https://archive.org/metadata/{}", identifier);
            if let Ok(resp) = client.get(&meta_url).send().await {
                    if let Ok(text) = resp.text().await {
                        if let Ok(meta_json) = serde_json::from_str::<serde_json::Value>(&text) {
                            let title = meta_json["metadata"]["title"]
                                .as_str()
                                .unwrap_or(identifier)
                                .to_string();
                            let description = meta_json["metadata"]["description"]
                                .as_str()
                                .map(|s: &str| s.to_string());
                            let (clean_title, year) = clean_scraped_title(&title);
                            let year = year.or_else(|| {
                                meta_json["metadata"]["year"]
                                    .as_str()
                                    .and_then(|y: &str| y.parse::<u32>().ok())
                            });

                        // Find best video file in files array
                        let mut best_file: Option<String> = None;
                        if let Some(files) = meta_json["files"].as_array() {
                            for f in files {
                                if let Some(name) = f.get("name").and_then(|v| v.as_str()) {
                                    let lower = name.to_lowercase();
                                    if lower.ends_with(".mp4") || lower.ends_with(".mkv") {
                                        best_file = Some(name.to_string());
                                        if !lower.contains("_512kb") {
                                            break; // prefer higher quality
                                        }
                                    }
                                }
                            }
                        }

                        let direct_stream_url = best_file.map(|f| {
                            format!("https://archive.org/download/{}/{}", identifier, f)
                        });
                        let poster_url = format!("https://archive.org/services/img/{}", identifier);
                        let media_type = detect_media_type(&clean_title, &trimmed, "");

                        return Ok(WebStreamInfo {
                            original_url: trimmed,
                            direct_stream_url,
                            raw_title: title,
                            clean_title,
                            description,
                            poster_url: Some(poster_url),
                            provider: "Archive.org".into(),
                            is_direct_media: false,
                            media_type,
                            year,
                            format: Some("mp4".into()),
                        });
                    }
                }
            }
        }
    }

    // 3. General Webpage / Streaming Site Scraping
    let resp = client
        .get(&trimmed)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,video/*,*/*;q=0.8")
        .send()
        .await
        .map_err(|e| format!("Network request failed: {}", e))?;

    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .to_string();

    // Check if redirect ended up at a direct media file
    if content_type.starts_with("video/") || content_type.contains("mpegurl") || is_direct_media_url(&final_url) {
        let filename = final_url
            .split('?')
            .next()
            .unwrap_or(&final_url)
            .split('/')
            .filter(|s| !s.is_empty())
            .last()
            .unwrap_or("Stream")
            .to_string();

        let (clean_title, year) = clean_scraped_title(&filename);
        let media_type = detect_media_type(&clean_title, &final_url, &content_type);

        return Ok(WebStreamInfo {
            original_url: trimmed,
            direct_stream_url: Some(final_url),
            raw_title: filename,
            clean_title,
            description: None,
            poster_url: None,
            provider: "Direct Stream".into(),
            is_direct_media: true,
            media_type,
            year,
            format: Some("mp4".into()),
        });
    }

    // Read HTML body
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read webpage content: {}", e))?;

    // Regex extractors
    let og_title_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:title["']\s+content=["']([^"']+)["']"#).unwrap();
    let og_title_alt = Regex::new(r#"(?i)<meta\s+content=["']([^"']+)["']\s+(?:property|name)=["']og:title["']"#).unwrap();
    let title_tag_re = Regex::new(r#"(?i)<title[^>]*>([^<]+)</title>"#).unwrap();
    let og_desc_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:description["']\s+content=["']([^"']+)["']"#).unwrap();
    let og_image_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:image["']\s+content=["']([^"']+)["']"#).unwrap();
    let og_video_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["'](?:og:video|og:video:url|og:video:secure_url)["']\s+content=["']([^"']+)["']"#).unwrap();
    let video_src_re = Regex::new(r#"(?i)<(?:video|source)[^>]+src=["']([^"']+)["']"#).unwrap();
    let m3u8_re = Regex::new(r#"(?i)["'](https?://[^"']+\.m3u8(?:[^"']*)?)["']"#).unwrap();
    let mp4_re = Regex::new(r#"(?i)["'](https?://[^"']+\.mp4(?:[^"']*)?)["']"#).unwrap();

    let mut raw_title = og_title_re
        .captures(&body)
        .or_else(|| og_title_alt.captures(&body))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .or_else(|| {
            title_tag_re
                .captures(&body)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string())
        })
        .unwrap_or_else(|| {
            trimmed
                .split('/')
                .filter(|s| !s.is_empty())
                .last()
                .unwrap_or("Web Stream")
                .to_string()
        });

    // Decode basic HTML entities
    raw_title = raw_title
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">");

    let (clean_title, year) = clean_scraped_title(&raw_title);

    let description = og_desc_re
        .captures(&body)
        .and_then(|c| c.get(1))
        .map(|m| {
            m.as_str()
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
        });

    let poster_url = og_image_re
        .captures(&body)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());

    // Check for direct video / HLS embed
    let mut direct_stream_url: Option<String> = None;

    if let Some(c) = m3u8_re.captures(&body) {
        if let Some(m) = c.get(1) {
            direct_stream_url = Some(m.as_str().to_string());
        }
    } else if let Some(c) = og_video_re.captures(&body) {
        if let Some(m) = c.get(1) {
            let v = m.as_str();
            if is_direct_media_url(v) {
                direct_stream_url = Some(v.to_string());
            }
        }
    } else if let Some(c) = video_src_re.captures(&body) {
        if let Some(m) = c.get(1) {
            let v = m.as_str();
            if is_direct_media_url(v) {
                if v.starts_with("//") {
                    direct_stream_url = Some(format!("https:{}", v));
                } else if v.starts_with("http") {
                    direct_stream_url = Some(v.to_string());
                }
            }
        }
    } else if let Some(c) = mp4_re.captures(&body) {
        if let Some(m) = c.get(1) {
            direct_stream_url = Some(m.as_str().to_string());
        }
    }

    // Streamtape extractor
    let mut provider = "Web Stream".to_string();
    if trimmed.contains("streamtape.com") || trimmed.contains("tapecontent.net") {
        provider = "Streamtape".to_string();
        // Streamtape links are reconstructed from robotlink or idealdirectlink
        let robotlink_re = Regex::new(r#"document\.getElementById\('robotlink'\)\.innerHTML\s*=\s*'([^']+)'\s*\+\s*\('([^']+)'\)\.substring\((\d+)\)"#).unwrap();
        if let Some(c) = robotlink_re.captures(&body) {
            if let (Some(base), Some(token), Some(sub)) = (c.get(1), c.get(2), c.get(3)) {
                if let Ok(skip) = sub.as_str().parse::<usize>() {
                    let tok_str = token.as_str();
                    if tok_str.len() >= skip {
                        let final_link = format!("https:{}{}", base.as_str(), &tok_str[skip..]);
                        direct_stream_url = Some(final_link);
                    }
                }
            }
        }
    }

    let media_type = detect_media_type(&clean_title, &trimmed, &content_type);

    Ok(WebStreamInfo {
        original_url: trimmed,
        direct_stream_url,
        raw_title,
        clean_title,
        description,
        poster_url,
        provider,
        is_direct_media: false,
        media_type,
        year,
        format: Some("mp4".into()),
    })
}

/// Just-In-Time stream URL resolver for playback.
#[tauri::command]
pub async fn resolve_web_stream_url(url: String) -> Result<String, String> {
    let trimmed = url.trim().to_string();
    if is_direct_media_url(&trimmed) {
        return Ok(trimmed);
    }

    // Fetch fresh info to bypass token expiration
    let info = fetch_web_stream_info(trimmed.clone()).await?;
    if let Some(stream) = info.direct_stream_url {
        Ok(stream)
    } else {
        // Fallback: return the original URL so HTML5 / libVLC can attempt native handling
        Ok(trimmed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_scraped_title_removes_release_tags() {
        let (title, year) = clean_scraped_title("Inception.2010.1080p.BluRay.x264.DTS-Moviebite.mp4");
        assert_eq!(title, "Inception");
        assert_eq!(year, Some(2010));

        let (title2, year2) = clean_scraped_title("Watch Oppenheimer (2023) Online Free | Streamtape");
        assert_eq!(title2, "Oppenheimer");
        assert_eq!(year2, Some(2023));
    }

    #[test]
    fn test_is_direct_media_url() {
        assert!(is_direct_media_url("https://example.com/video.mp4"));
        assert!(is_direct_media_url("https://example.com/live/master.m3u8?token=xyz"));
        assert!(!is_direct_media_url("https://streamtape.com/v/123456"));
    }
}

