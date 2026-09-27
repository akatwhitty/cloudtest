import { invoke } from "@tauri-apps/api/core";
import type { LibraryType, MediaItem } from "../store/appStore";

export type WebStreamInfo = {
  original_url: string;
  direct_stream_url?: string | null;
  raw_title: string;
  clean_title: string;
  description?: string | null;
  poster_url?: string | null;
  provider: string;
  is_direct_media: boolean;
  media_type: string;
  year?: number | null;
  format?: string | null;
  season?: number | null;
  episode?: number | null;
};

export type DiscoveredRelease = {
  title: string;
  post_url: string;
  thumbnail?: string | null;
  date?: string | null;
  site_domain: string;
  media_type: string;
  season?: number | null;
  episode?: number | null;
};

export type SiteDiscoveryFeed = {
  site_url: string;
  site_title: string;
  releases: DiscoveredRelease[];
};

export type MatchedMetadata = {
  title: string;
  year?: number;
  overview?: string;
  posterUrl?: string;
  backdropUrl?: string;
  rating?: number;
  genres?: string[];
  metadataSource?: "cinemeta" | "tmdb" | "manual";
  metadataId?: string;
};

export type WebStreamDownloadRequest = {
  download_id: string;
  stream_url: string;
  original_url?: string;
  filename: string;
  destination_dir?: string;
  remote_upload_path?: string;
  config_path?: string;
};

/**
 * Downloads a web stream or HLS stream and remuxes into a clean .mp4 using yt-dlp.
 */
export async function downloadWebStream(req: WebStreamDownloadRequest): Promise<string> {
  return invoke<string>("download_web_stream", { req });
}

/**
 * Fetch web stream metadata, OpenGraph tags, and direct stream links via native Rust.
 */
export async function fetchWebStreamInfo(url: string): Promise<WebStreamInfo> {
  return invoke<WebStreamInfo>("fetch_web_stream_info", { url: url.trim() });
}

/**
 * Just-in-time stream URL resolver for playback (e.g. bypasses expiring CDN tokens).
 */
export async function resolveWebStreamUrl(url: string): Promise<string> {
  try {
    return await invoke<string>("resolve_web_stream_url", { url: url.trim() });
  } catch (err) {
    console.warn("Failed to resolve stream URL JIT, falling back to original:", err);
    return url;
  }
}

/**
 * Crawl website releases feed for in-app Stremio-style discovery.
 */
export async function crawlWebsiteReleases(url: string): Promise<SiteDiscoveryFeed> {
  return invoke<SiteDiscoveryFeed>("crawl_website_releases", { url: url.trim() });
}

/**
 * Search or browse live US radio stations via iHeartRadio.
 */
export async function searchIheartRadio(query?: string): Promise<SiteDiscoveryFeed> {
  return invoke<SiteDiscoveryFeed>("search_iheart_radio", { query: query?.trim() || null });
}

/**
 * Search songs and complete albums on JioSaavn with high-efficiency AAC (.m4a).
 */
export async function searchJiosaavnStreams(query: string): Promise<SiteDiscoveryFeed> {
  return invoke<SiteDiscoveryFeed>("search_jiosaavn_streams", { query: query.trim() });
}

/**
 * Search or browse live sports events and PPV via streamed.pk API.
 */
export async function searchStreamedSports(query?: string): Promise<SiteDiscoveryFeed> {
  return invoke<SiteDiscoveryFeed>("search_streamed_sports", { query: query?.trim() || null });
}

/**
 * Search shadow library books on LibGen (epubs, pdfs, mobi).
 */
export async function searchLibgenBooks(query: string): Promise<SiteDiscoveryFeed> {
  return invoke<SiteDiscoveryFeed>("search_libgen_books", { query: query.trim() });
}

/**
 * Query Cinemeta and TMDB to match rich poster art, backdrop, and synopsis for a scraped stream.
 */
export async function matchMetadataForStream(
  cleanTitle: string,
  mediaType: LibraryType,
  yearHint?: number | null,
  tmdbApiKey?: string
): Promise<MatchedMetadata> {
  const fallback: MatchedMetadata = {
    title: cleanTitle,
    year: yearHint ?? undefined,
    metadataSource: "manual",
  };

  if (!cleanTitle.trim()) return fallback;

  // 1. Cinemeta lookup (Free, fast, no API key required)
  if (mediaType === "movies" || mediaType === "tv") {
    const cType = mediaType === "tv" ? "series" : "movie";
    try {
      const res = await fetch(
        `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(cleanTitle)}.json`
      );
      if (res.ok) {
        const data = await res.json();
        const metas = data?.metas;
        if (Array.isArray(metas) && metas.length > 0) {
          // If yearHint provided, try to find matching release year
          let best = metas[0];
          if (yearHint) {
            const exact = metas.find((m: any) => {
              const y = parseInt(String(m.year || m.releaseInfo || "").split("-")[0]);
              return y === yearHint;
            });
            if (exact) best = exact;
          }

          const parsedYear = parseInt(String(best.year || best.releaseInfo || "").split("-")[0]);

          return {
            title: best.name || cleanTitle,
            year: !isNaN(parsedYear) ? parsedYear : yearHint ?? undefined,
            overview: best.description,
            posterUrl: best.poster,
            backdropUrl: best.background,
            rating: typeof best.imdbRating === "number" ? best.imdbRating : parseFloat(best.imdbRating) || undefined,
            genres: Array.isArray(best.genres) ? best.genres : undefined,
            metadataSource: "cinemeta",
            metadataId: best.id,
          };
        }
      }
    } catch (e) {
      console.warn("Cinemeta lookup failed:", e);
    }
  }

  // 2. TMDB lookup if API key is provided
  if (tmdbApiKey && (mediaType === "movies" || mediaType === "tv")) {
    const tmdbType = mediaType === "tv" ? "tv" : "movie";
    try {
      const res = await fetch(
        `https://api.themoviedb.org/3/search/${tmdbType}?query=${encodeURIComponent(cleanTitle)}&language=en-US&page=1`,
        { headers: { Authorization: `Bearer ${tmdbApiKey}` } }
      );
      if (res.ok) {
        const data = await res.json();
        const results = data?.results;
        if (Array.isArray(results) && results.length > 0) {
          const top = results[0];
          const rawDate = top.release_date || top.first_air_date || "";
          const y = parseInt(rawDate.split("-")[0]);

          return {
            title: top.title || top.name || cleanTitle,
            year: !isNaN(y) ? y : yearHint ?? undefined,
            overview: top.overview,
            posterUrl: top.poster_path ? `https://image.tmdb.org/t/p/w500${top.poster_path}` : undefined,
            backdropUrl: top.backdrop_path ? `https://image.tmdb.org/t/p/original${top.backdrop_path}` : undefined,
            rating: typeof top.vote_average === "number" ? top.vote_average : undefined,
            metadataSource: "tmdb",
            metadataId: String(top.id),
          };
        }
      }
    } catch (e) {
      console.warn("TMDB search failed:", e);
    }
  }

  return fallback;
}

/**
 * Check if a URL points to a specific video/audio file or specific watch page,
 * rather than a site root or catalog to crawl.
 */
export function isSpecificStreamOrFile(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  const clean = trimmed.split("?")[0].split("#")[0].toLowerCase();

  // Direct media extensions
  if (
    clean.endsWith(".mp4") ||
    clean.endsWith(".mkv") ||
    clean.endsWith(".webm") ||
    clean.endsWith(".m3u8") ||
    clean.endsWith(".mpd") ||
    clean.endsWith(".avi") ||
    clean.endsWith(".mov") ||
    clean.endsWith(".flv") ||
    clean.endsWith(".ts") ||
    clean.endsWith(".m4v") ||
    clean.endsWith(".mp3") ||
    clean.endsWith(".m4a") ||
    clean.endsWith(".aac") ||
    clean.endsWith(".flac") ||
    clean.endsWith(".wav") ||
    clean.endsWith(".ogg") ||
    clean.endsWith(".opus") ||
    clean.endsWith(".epub") ||
    clean.endsWith(".pdf") ||
    clean.endsWith(".mobi")
  ) {
    return true;
  }

  // Specific watch / episode pages on video platforms & hosters
  return (
    trimmed.includes("/watch/") ||
    trimmed.includes("/watch?") ||
    trimmed.includes("/episode-") ||
    trimmed.includes("/details/") ||
    trimmed.includes("/view_video.php") ||
    trimmed.includes("/post/") ||
    trimmed.includes("/video/") ||
    trimmed.includes("/e/") ||
    trimmed.includes("/v/")
  );
}

