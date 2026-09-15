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
        .redirect(reqwest::redirect::Policy::limited(10))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))
}

/// Follow 302/301 redirects using HEAD requests without downloading multi-gigabyte video bodies.
async fn resolve_redirect_head(url: &str, referer: Option<&str>) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(10))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .ok()?;

    let mut req = client.head(url);
    if let Some(r) = referer {
        req = req.header("Referer", r);
    }
    if let Ok(resp) = req.send().await {
        let final_url = resp.url().to_string();
        if resp.status().is_success() || resp.status().is_redirection() {
            return Some(final_url);
        }
    }
    None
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

    let adult_tokens = ["adult", "xxx", "porn", "hentai", "jav", "erotic", "nsfw", "sxyprn"];
    if adult_tokens.iter().any(|&tok| lower_title.contains(tok) || lower_url.contains(tok)) {
        return "adult".to_string();
    }

    let tv_re = Regex::new(r"(?i)\b(s\d{1,2}e\d{1,2}|season\s*\d+|episode\s*\d+)\b").unwrap();
    if tv_re.is_match(&lower_title) || tv_re.is_match(&lower_url) || lower_url.contains("/watch/tv/") {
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

// ─────────────────────────────────────────────────────────────────────────────
// Host Extractors Ported from DirectPlay Extension
// ─────────────────────────────────────────────────────────────────────────────

/// MovieBite (`moviebite.org`): Extracts 1080p HLS playlists via verified internal API.
async fn extract_moviebite(url: &str, client: &reqwest::Client) -> Result<WebStreamInfo, String> {
    let movie_re = Regex::new(r"(?i)moviebite\.org/watch/(movie|tv)/(\d+)").unwrap();
    let (media_type, tmdb_id) = if let Some(cap) = movie_re.captures(url) {
        (cap[1].to_lowercase(), cap[2].to_string())
    } else {
        return Err("Not a supported MovieBite watch link".to_string());
    };

    let mut episode = "1".to_string();
    if let Ok(parsed_url) = reqwest::Url::parse(url) {
        for (k, v) in parsed_url.query_pairs() {
            if k == "ep" || k == "episode" || k == "e" {
                episode = v.to_string();
            }
        }
    }

    let api_url = format!(
        "https://moviebite.org/api/watch?id={}&tmdbId={}&type={}&mediaType={}&ep={}&episode={}&mode=fast&expand=0",
        tmdb_id, tmdb_id, media_type, media_type, episode, episode
    );

    let resp = client
        .get(&api_url)
        .header("Accept", "application/json")
        .header("X-MovieBite-Client", "1")
        .header("Referer", url)
        .send()
        .await
        .map_err(|e| format!("MovieBite API request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("MovieBite API returned status {}", resp.status()));
    }

    let text = resp.text().await.map_err(|e| format!("Failed reading MovieBite response: {}", e))?;
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("Failed parsing MovieBite JSON: {}", e))?;
    let streams = json["results"]["streams"].as_array().ok_or("No streams found in MovieBite response")?;
    if streams.is_empty() {
        return Err("No playable streams available on MovieBite for this title".to_string());
    }

    let best_stream = &streams[0];
    let stream_url_raw = best_stream["url"].as_str().unwrap_or("");
    let direct_url = if stream_url_raw.starts_with("/stream-embed/") {
        format!("https://moviebite.org{}", stream_url_raw)
    } else {
        stream_url_raw.to_string()
    };

    let quality = best_stream["quality"].as_str().unwrap_or("1080p HD");
    let provider_name = format!("MovieBite ({})", quality);

    let title_raw = json["results"]["source"].as_str()
        .or_else(|| json["results"]["media"]["title"].as_str())
        .unwrap_or("Movie");
    let (clean_title, year) = clean_scraped_title(title_raw);

    Ok(WebStreamInfo {
        original_url: url.to_string(),
        direct_stream_url: Some(direct_url),
        raw_title: title_raw.to_string(),
        clean_title,
        description: None,
        poster_url: None,
        provider: provider_name,
        is_direct_media: false,
        media_type: if media_type == "tv" { "tv".into() } else { "movies".into() },
        year,
        format: Some("m3u8".into()),
    })
}

/// Streamtape (`streamtape.com`, `streamtape.to`, `streamtape.net`, `streamtape.xyz`):
/// Normalizes endpoint and captures 302 redirect via HEAD request to tapecontent.net.
async fn extract_streamtape(url: &str, body: &str) -> Option<String> {
    let mut normalized_url: Option<String> = None;

    // 1. Look for robotlink or ideoolink innerHTML pattern
    let robotlink_re = Regex::new(r#"document\.getElementById\(['"](?:robotlink|ideoolink|ideoooolink)['"]\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*\(['"]([^'"]+)['"]\)\.substring\((\d+)\)"#).ok()?;
    if let Some(c) = robotlink_re.captures(body) {
        if let (Some(base), Some(token), Some(sub)) = (c.get(1), c.get(2), c.get(3)) {
            if let Ok(skip) = sub.as_str().parse::<usize>() {
                let tok_str = token.as_str();
                if tok_str.len() >= skip {
                    let mut link = format!("https:{}{}", base.as_str(), &tok_str[skip..]);
                    if !link.starts_with("http") {
                        link = format!("https://{}", link.trim_start_matches('/'));
                    }
                    normalized_url = Some(link);
                }
            }
        }
    }

    // 2. Regex for token parameters: id=...&expires=...&ip=...&token=...
    if normalized_url.is_none() {
        let token_re = Regex::new(r"id=([a-zA-Z0-9_-]+)&expires=(\d+)&ip=([a-zA-Z0-9_-]+)&token=([a-zA-Z0-9_-]+)").ok()?;
        if let Some(m) = token_re.captures(body) {
            normalized_url = Some(format!(
                "https://streamtape.to/get_video?id={}&expires={}&ip={}&token={}",
                &m[1], &m[2], &m[3], &m[4]
            ));
        }
    }

    // 3. Normalize endpoint
    if let Some(mut stream_url) = normalized_url {
        if let Ok(parsed) = reqwest::Url::parse(&stream_url) {
            if let Some(qs) = parsed.query() {
                if qs.contains("id=") && qs.contains("token=") {
                    stream_url = format!("https://streamtape.to/get_video?{}", qs);
                }
            }
        }
        // Follow 302 redirect via HEAD request to capture direct tapecontent.net URL
        if let Some(final_url) = resolve_redirect_head(&stream_url, Some(url)).await {
            return Some(final_url);
        }
        return Some(stream_url);
    }
    None
}

/// Doodstream (`dood.watch`, `dood.to`, `doodstream.com`, `dooood.com`, etc.):
/// Fetches /pass_md5/{hash} with Referer and appends data token + expiry.
async fn extract_doodstream(url: &str, body: &str, client: &reqwest::Client) -> Option<String> {
    let parsed_url = reqwest::Url::parse(url).ok()?;
    let origin = format!("{}://{}", parsed_url.scheme(), parsed_url.host_str()?);

    let hash_re = Regex::new(r"/pass_md5/([\w]+)").ok()?;
    let hash = hash_re.captures(body)?.get(1)?.as_str().to_string();

    let token_re = Regex::new(r#"data\s*\+\s*["']([a-zA-Z0-9]{10,20})["']"#).ok()?;
    let token = token_re.captures(body)?.get(1)?.as_str().to_string();

    let expiry_re = Regex::new(r#"expiry\s*[=:]\s*["']?(\d{10,13})["']?"#).ok()?;
    let expiry = if let Some(m) = expiry_re.captures(body) {
        m.get(1)?.as_str().to_string()
    } else {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
        (now + 3600).to_string()
    };

    let pass_url = format!("{}/pass_md5/{}", origin, hash);
    let resp = client
        .get(&pass_url)
        .header("Referer", format!("{}/", origin))
        .send()
        .await
        .ok()?;

    if let Ok(cdn_base) = resp.text().await {
        let base = cdn_base.trim();
        if base.starts_with("http") {
            return Some(format!("{}{}?token={}&expiry={}", base, token, token, expiry));
        }
    }
    None
}

/// Mixdrop (`mixdrop.ag`, `mixdrop.co`, `mixdrop.to`, `mixdrop.sx`, `mixdrop.bz`):
/// Unpacks MDCore.wurl or (url|src) matching .mp4/.webm.
fn extract_mixdrop(body: &str) -> Option<String> {
    let wurl_re = Regex::new(r#"(?:MDCore\.)?wurl\s*=\s*["']([^"']+)["']"#).ok()?;
    if let Some(c) = wurl_re.captures(body) {
        let url = c.get(1)?.as_str();
        return Some(if url.starts_with("//") { format!("https:{}", url) } else { url.to_string() });
    }
    let src_re = Regex::new(r#""(?:url|src)"\s*:\s*"(https?:[^"]+\.(?:mp4|webm)[^"]*)""#).ok()?;
    if let Some(c) = src_re.captures(body) {
        return Some(c.get(1)?.as_str().to_string());
    }
    None
}

/// Filemoon (`filemoon.sx`, `filemoon.in`, `filemoon.to`, `filemoon.pk`):
/// Extracts JWPlayer config or master .m3u8 playlist.
fn extract_filemoon(body: &str) -> Option<String> {
    let m3u8_re = Regex::new(r#"["']file["']\s*:\s*["'](https?:[^"']+\.m3u8[^"']*)["']"#).ok()?;
    if let Some(c) = m3u8_re.captures(body) {
        return Some(c.get(1)?.as_str().to_string());
    }
    None
}

/// Bunkr (`bunkr.pk`, `bunkrr.su`, `bunkr.si`, etc.):
/// Extracts jsCDN + signUrl and calls sign API for authenticated CDN stream.
async fn extract_bunkr(_url: &str, body: &str, client: &reqwest::Client) -> Option<String> {
    let cdn_re = Regex::new(r#"var\s+jsCDN\s*=\s*["']([^"']+)["']"#).ok()?;
    let sign_re = Regex::new(r#"var\s+signUrl\s*=\s*["']([^"']+)["']"#).ok()?;

    let js_cdn = cdn_re.captures(body)?.get(1)?.as_str().to_string();
    let sign_url = sign_re.captures(body).and_then(|c| c.get(1)).map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "https://glb-apisign.cdn.cr/sign".to_string());

    let mut cdn_url = reqwest::Url::parse(&js_cdn).ok()?;
    let path = cdn_url.path().to_string();

    let sign_req_url = format!("{}?path={}", sign_url, &path);
    let resp = client.get(&sign_req_url).send().await.ok()?;
    let text = resp.text().await.ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;

    let token = json["token"].as_str()?;
    let ex = json["ex"].to_string();

    cdn_url.query_pairs_mut().append_pair("token", token).append_pair("ex", &ex);
    Some(cdn_url.to_string())
}

/// Filester (`filester.sh`, `filester.me`, `filester.si`, `filester.gg`):
/// POSTs file slug to /v2/api/public/view for short-lived stream token.
async fn extract_filester(url: &str, client: &reqwest::Client) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let origin = format!("{}://{}", parsed.scheme(), parsed.host_str()?);
    let slug = parsed.path().trim_end_matches('/').split('/').last()?;

    let api_url = format!("{}/v2/api/public/view", origin);
    let payload = serde_json::json!({ "file_slug": slug }).to_string();
    let resp = client.post(&api_url)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .ok()?;
    let text = resp.text().await.ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;

    if json["success"].as_bool() == Some(true) {
        let server = json["server"].as_str().unwrap_or("https://cn1.filester.me");
        let file = json["file"].as_str()?;
        let token = json["token"].as_str()?;
        return Some(format!("{}/v2/{}?token={}", server, file, token));
    }
    None
}

/// Sxyprn (`sxyprn.com`, `sxyprn.net`):
/// Decodes data-vnfo using ssut51 + boo Base64 algorithm and captures redirect.
async fn extract_sxyprn(url: &str, body: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;

    let vnfo_re = Regex::new(r#"class=["'][^"']*vidsnfo[^"']*["'][^>]*data-vnfo=["']([^"']+)["']"#).ok()?;
    let vnfo_raw = vnfo_re.captures(body)?.get(1)?.as_str().replace("&quot;", "\"");
    let vnfo_json: serde_json::Value = serde_json::from_str(&vnfo_raw).ok()?;

    let raw_val = vnfo_json.as_object()?.values().next()?.as_str()?;
    let mut tmp: Vec<String> = raw_val.split('/').map(|s| s.to_string()).collect();
    if tmp.len() < 8 {
        return None;
    }

    let ssut51 = |s: &str| -> i64 {
        s.chars().filter_map(|c| c.to_digit(10)).map(|d| d as i64).sum()
    };
    let boo = |ss: i64, host_str: &str, es: i64| -> String {
        use base64::prelude::*;
        let s = format!("{}-{}-{}", ss, host_str, es);
        BASE64_STANDARD.encode(s).replace('+', "-").replace('/', "_").replace('=', ".")
    };

    let s6 = ssut51(&tmp[6]);
    let s7 = ssut51(&tmp[7]);
    tmp[1] = format!("{}8/{}", tmp[1], boo(s6, host, s7));
    if let Ok(val5) = tmp[5].parse::<i64>() {
        tmp[5] = (val5 - s6 - s7).to_string();
    }

    let decoded_url = format!("https://{}/{}", host, tmp.join("/"));
    if let Some(final_url) = resolve_redirect_head(&decoded_url, Some(url)).await {
        return Some(final_url);
    }
    Some(decoded_url)
}

/// Archive.org: Queries metadata API for highest quality video and poster.
async fn extract_archive_org(url: &str, client: &reqwest::Client) -> Result<WebStreamInfo, String> {
    let identifier = url
        .split("archive.org/details/")
        .nth(1)
        .unwrap_or("")
        .split('/')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");

    if identifier.is_empty() {
        return Err("Invalid Archive.org URL".to_string());
    }

    let meta_url = format!("https://archive.org/metadata/{}", identifier);
    let resp = client.get(&meta_url).send().await.map_err(|e| e.to_string())?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let meta_json: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;

    let title = meta_json["metadata"]["title"]
        .as_str()
        .unwrap_or(identifier)
        .to_string();
    let description = meta_json["metadata"]["description"]
        .as_str()
        .map(|s| s.to_string());
    let (clean_title, year) = clean_scraped_title(&title);
    let year = year.or_else(|| {
        meta_json["metadata"]["year"]
            .as_str()
            .and_then(|y| y.parse::<u32>().ok())
    });

    let mut best_file: Option<String> = None;
    if let Some(files) = meta_json["files"].as_array() {
        for f in files {
            if let Some(name) = f.get("name").and_then(|v| v.as_str()) {
                let lower = name.to_lowercase();
                if lower.ends_with(".mp4") || lower.ends_with(".mkv") {
                    best_file = Some(name.to_string());
                    if !lower.contains("_512kb") {
                        break;
                    }
                }
            }
        }
    }

    let direct_stream_url = best_file.map(|f| {
        format!("https://archive.org/download/{}/{}", identifier, f)
    });
    let poster_url = format!("https://archive.org/services/img/{}", identifier);
    let media_type = detect_media_type(&clean_title, url, "");

    Ok(WebStreamInfo {
        original_url: url.to_string(),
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
    })
}

/// Fetch web stream info and metadata from any video link, streaming page, or tube URL.
#[tauri::command]
pub async fn fetch_web_stream_info(url: String) -> Result<WebStreamInfo, String> {
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return Err("URL is empty".to_string());
    }

    let client = build_client()?;

    // 1. Direct Media Link Check (.mp4, .mkv, .m3u8, etc.)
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

    // 2. MovieBite API Extraction
    if trimmed.contains("moviebite.org/watch/") {
        if let Ok(info) = extract_moviebite(&trimmed, &client).await {
            return Ok(info);
        }
    }

    // 3. Archive.org Metadata Check
    if trimmed.contains("archive.org/details/") {
        if let Ok(info) = extract_archive_org(&trimmed, &client).await {
            return Ok(info);
        }
    }

    // 4. Filester Check
    if trimmed.contains("filester.") && trimmed.contains("/d/") {
        if let Some(direct) = extract_filester(&trimmed, &client).await {
            let (clean_title, year) = clean_scraped_title(&trimmed);
            return Ok(WebStreamInfo {
                original_url: trimmed.clone(),
                direct_stream_url: Some(direct),
                raw_title: clean_title.clone(),
                clean_title,
                description: None,
                poster_url: None,
                provider: "Filester".into(),
                is_direct_media: false,
                media_type: "movies".into(),
                year,
                format: Some("mp4".into()),
            });
        }
    }

    // 5. General Webpage / Streaming Site Scraping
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

    // OpenGraph & metadata tags
    let og_title_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:title["']\s+content=["']([^"']+)["']"#).unwrap();
    let og_title_alt = Regex::new(r#"(?i)<meta\s+content=["']([^"']+)["']\s+(?:property|name)=["']og:title["']"#).unwrap();
    let title_tag_re = Regex::new(r#"(?i)<title[^>]*>([^<]+)</title>"#).unwrap();
    let og_desc_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:description["']\s+content=["']([^"']+)["']"#).unwrap();
    let og_image_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["']og:image["']\s+content=["']([^"']+)["']"#).unwrap();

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

    let mut direct_stream_url: Option<String> = None;
    let mut provider = "Web Stream".to_string();

    // 6. Host-Specific Resolvers
    let lower_url = trimmed.to_lowercase();
    if lower_url.contains("streamtape.") || lower_url.contains("tapecontent.net") {
        provider = "Streamtape".to_string();
        direct_stream_url = extract_streamtape(&trimmed, &body).await;
    } else if lower_url.contains("dood.") || lower_url.contains("doodstream.") || lower_url.contains("dooood.") || lower_url.contains("doods.") {
        provider = "Doodstream".to_string();
        direct_stream_url = extract_doodstream(&trimmed, &body, &client).await;
    } else if lower_url.contains("mixdrop.") {
        provider = "Mixdrop".to_string();
        direct_stream_url = extract_mixdrop(&body);
    } else if lower_url.contains("filemoon.") {
        provider = "Filemoon".to_string();
        direct_stream_url = extract_filemoon(&body);
    } else if lower_url.contains("bunkr.") || lower_url.contains("bunkrr.") {
        provider = "Bunkr".to_string();
        direct_stream_url = extract_bunkr(&trimmed, &body, &client).await;
    } else if lower_url.contains("sxyprn.") {
        provider = "Sxyprn".to_string();
        direct_stream_url = extract_sxyprn(&trimmed, &body).await;
    } else if lower_url.contains("my.1anime.site") {
        provider = "1Anime".to_string();
        let source_re = Regex::new(r#"<source[^>]+src=["'](/stream/[^"']+)["']"#).unwrap();
        if let Some(c) = source_re.captures(&body) {
            let stream_path = c.get(1).unwrap().as_str();
            let stream_url = format!("https://my.1anime.site{}", stream_path);
            direct_stream_url = resolve_redirect_head(&stream_url, Some(&trimmed)).await;
        }
    } else if lower_url.contains("cloudbate.") {
        provider = "Cloudbate".to_string();
        let cloud_re = Regex::new(r#"video_url\s*:\s*['"]([^'"]+\.mp4/\?v-acctoken=[^'"]+)['"]"#).unwrap();
        if let Some(c) = cloud_re.captures(&body) {
            direct_stream_url = Some(c.get(1).unwrap().as_str().to_string());
        }
    }

    // 7. Generic Fallback: HTML5 Video & HLS Links
    if direct_stream_url.is_none() {
        let m3u8_re = Regex::new(r#"(?i)["'](https?://[^"']+\.m3u8(?:[^"']*)?)["']"#).unwrap();
        let og_video_re = Regex::new(r#"(?i)<meta\s+(?:property|name)=["'](?:og:video|og:video:url|og:video:secure_url)["']\s+content=["']([^"']+)["']"#).unwrap();
        let video_src_re = Regex::new(r#"(?i)<(?:video|source)[^>]+src=["']([^"']+)["']"#).unwrap();
        let mp4_re = Regex::new(r#"(?i)["'](https?://[^"']+\.mp4(?:[^"']*)?)["']"#).unwrap();

        if let Some(c) = m3u8_re.captures(&body) {
            direct_stream_url = Some(c.get(1).unwrap().as_str().to_string());
        } else if let Some(c) = og_video_re.captures(&body) {
            let v = c.get(1).unwrap().as_str();
            if is_direct_media_url(v) {
                direct_stream_url = Some(v.to_string());
            }
        } else if let Some(c) = video_src_re.captures(&body) {
            let v = c.get(1).unwrap().as_str();
            if is_direct_media_url(v) {
                if v.starts_with("//") {
                    direct_stream_url = Some(format!("https:{}", v));
                } else if v.starts_with("http") {
                    direct_stream_url = Some(v.to_string());
                }
            }
        } else if let Some(c) = mp4_re.captures(&body) {
            direct_stream_url = Some(c.get(1).unwrap().as_str().to_string());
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
    if is_direct_media_url(&trimmed) && !trimmed.contains("streamtape") && !trimmed.contains("moviebite") {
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
