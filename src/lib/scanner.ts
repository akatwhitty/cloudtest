import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStore, type MediaItem, type Library } from "../store/appStore";
import { useToastStore } from "../store/toastStore";
import { log } from "./log";

type DiscoveredFile = {
  remote_path: string;
  filename: string;
  size: number;
  is_dir: boolean;
  mime_type: string | null;
};

type LibraryScanResult = {
  library_id: string;
  new_files: DiscoveredFile[];
  removed_paths: string[];
  total_found: number;
  errors: string[];
};

type ParsedTitle = {
  title: string;
  year?: number;
  season?: number;
  episode?: number;
  is_episode: boolean;
};

// ─── Throttled & Timed Fetch (Guaranteed Non-Blocking) ───────────────────────

let lastRequestTime = 0;
const MIN_REQUEST_GAP = 120; // ms between requests
const REQUEST_TIMEOUT_MS = 5000; // hard timeout per API call
let isQuotaExceeded = false; // Set only on a genuine rate-limit response

/** Hosts that have rate-limited us this scan; skipped until the scan restarts. */
const throttledHosts = new Set<string>();

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function rateLimitedFetchWithTimeout(
  url: string,
  options: RequestInit = {}
): Promise<Response | null> {
  const now = Date.now();
  const wait = Math.max(0, MIN_REQUEST_GAP - (now - lastRequestTime));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestTime = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch with a real retry loop and per-host rate-limit tracking.
 *
 * Only 429 (and 503) mark a host as throttled — a 403 usually means a bad or
 * missing API key for *that* provider, so it must not silently disable
 * metadata for every other provider too.
 */
async function safeFetchApi(
  url: string,
  options?: RequestInit,
  retries = 2
): Promise<Response | null> {
  const host = hostOf(url);
  if (throttledHosts.has(host)) return null;

  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const resp = await rateLimitedFetchWithTimeout(url, options);
    lastResponse = resp;

    if (resp && resp.ok) return resp;

    if (resp && (resp.status === 429 || resp.status === 503)) {
      throttledHosts.add(host);
      isQuotaExceeded = true;
      return null;
    }

    // 4xx other than rate limits won't fix themselves — don't burn retries.
    if (resp && resp.status >= 400 && resp.status < 500) return resp;

    // Network error or 5xx: back off and retry.
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }

  return lastResponse;
}

// ─── Book & Audiobook Directory Helper ──────────────────────────────────────

const GENERIC_BOOK_FOLDERS = new Set([
  "book", "books", "audiobook", "audiobooks", "audio", "ebook", "ebooks",
  "epub", "epubs", "pdf", "pdfs", "misc", "other",
]);

export function extractBookInfo(
  remotePath: string,
  filename: string,
  remoteRoots: string[] = []
): { title: string; album?: string; author?: string; year?: number } {
  const root =
    remoteRoots.find((p) => remotePath.startsWith(p.replace(/\/$/, "") + "/")) ??
    remoteRoots[0] ??
    "";
  const rel = root ? remotePath.slice(root.replace(/\/$/, "").length + 1) : remotePath;

  const parts = rel.split("/").filter(Boolean);
  parts.pop(); // drop the filename; folders only

  while (parts.length > 0 && GENERIC_BOOK_FOLDERS.has(parts[0].toLowerCase())) {
    parts.shift();
  }

  const fileNameNoExt = filename.replace(/\.[^/.]+$/, "");
  const cleanTitle = fileNameNoExt
    .replace(/^(\d+[\s._-]+|chapter[\s._-]+\d+[\s._-]*)/i, "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .trim();

  const title = cleanTitle || fileNameNoExt;
  let album: string | undefined;
  let author: string | undefined;
  let year: number | undefined;

  if (parts.length >= 2) {
    author = parts[parts.length - 2];
    const albumFolder = parts[parts.length - 1];
    const yMatch = albumFolder.match(/\((\d{4})\)$/);
    if (yMatch) {
      year = parseInt(yMatch[1], 10);
      album = albumFolder.replace(/\s*\(\d{4}\)$/, "").trim();
    } else {
      album = albumFolder;
    }
  } else if (parts.length === 1) {
    const folder = parts[0];
    if (folder.includes(" - ")) {
      const split = folder.split(" - ");
      author = split[0].trim();
      const rest = split.slice(1).join(" - ").trim();
      const yMatch = rest.match(/\((\d{4})\)$/);
      if (yMatch) {
        year = parseInt(yMatch[1], 10);
        album = rest.replace(/\s*\(\d{4}\)$/, "").trim();
      } else {
        album = rest;
      }
    } else {
      const yMatch = folder.match(/\((\d{4})\)$/);
      if (yMatch) {
        year = parseInt(yMatch[1], 10);
        album = folder.replace(/\s*\(\d{4}\)$/, "").trim();
      } else {
        album = folder;
      }
    }
  }

  return {
    title,
    album,
    author,
    year,
  };
}

// ─── Music path parsing ─────────────────────────────────────────────────────

/** Folder names that carry no artist information and should be skipped. */
const GENERIC_MUSIC_FOLDERS = new Set([
  "album", "albums", "music", "songs", "singles", "compilations",
  "various artists", "va", "misc", "other",
]);

/**
 * Derive artist / album / track from the folder layout.
 *
 * Libraries are almost always `Music/Artist/Album/Track.ext`, so the structure
 * already holds everything we need. Relying on a per-track MusicBrainz lookup
 * instead left the great majority of a 15k-track library filed under
 * "Unknown Artist" whenever matching failed or had not run yet.
 */
export function extractMusicInfo(
  remotePath: string,
  filename: string,
  remoteRoots: string[]
): { artist?: string; album?: string; title: string; trackNumber?: number; year?: number } {
  const root =
    remoteRoots.find((p) => remotePath.startsWith(p.replace(/\/$/, "") + "/")) ??
    remoteRoots[0] ??
    "";
  const rel = root ? remotePath.slice(root.replace(/\/$/, "").length + 1) : remotePath;

  const parts = rel.split("/").filter(Boolean);
  parts.pop(); // drop the filename; folders only

  // Skip container folders like "Music/Album/Artist/…".
  while (parts.length > 0 && GENERIC_MUSIC_FOLDERS.has(parts[0].toLowerCase())) {
    parts.shift();
  }

  let artist: string | undefined;
  let album: string | undefined;

  if (parts.length >= 2) {
    artist = parts[0];
    album = parts[parts.length - 1];
  } else if (parts.length === 1) {
    // A single folder is often "Artist - Album (Year)".
    const dash = parts[0].split(" - ");
    if (dash.length >= 2) {
      artist = dash[0].trim();
      album = dash.slice(1).join(" - ").trim();
    } else {
      album = parts[0];
    }
  }

  // A year in the album folder is worth keeping, but not in the display name.
  let year: number | undefined;
  if (album) {
    const m = album.match(/[[(](19\d\d|20\d\d)[\])]/);
    if (m) year = parseInt(m[1]);
    album = album
      .replace(/\[\d{6,}\]/g, "")        // catalogue ids
      .replace(/[[(](19\d\d|20\d\d)[\])]/g, "")
      .replace(/^\[E\]\s*/i, "")
      .trim();
  }

  const stem = filename.replace(/\.[^/.]+$/, "");

  // Leading track number, e.g. "05 - Title" or "12 Title".
  const trackMatch = stem.match(/^(\d{1,3})\s*[-._]?\s+/);
  const trackNumber = trackMatch ? parseInt(trackMatch[1]) : undefined;

  let title = trackMatch ? stem.slice(trackMatch[0].length) : stem;
  // Scene files often repeat "Artist - " in the filename.
  if (artist && title.toLowerCase().startsWith(artist.toLowerCase() + " - ")) {
    title = title.slice(artist.length + 3);
  }
  title = title
    .replace(/[[(]explicit[\])]/gi, "")
    .replace(/[_]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  return { artist, album, title: title || stem, trackNumber, year };
}

// ─── TV path parsing ────────────────────────────────────────────────────────

const GENERIC_TV_FOLDERS = new Set([
  "tv", "tv shows", "tv-shows", "tvshows", "shows", "series",
  "television", "videos", "video", "episodes",
]);

export function extractTvInfo(
  remotePath: string,
  filename: string,
  remoteRoots: string[]
): {
  showTitle?: string;
  season?: number;
  episode?: number;
  year?: number;
  cleanTitle?: string;
} {
  const root =
    remoteRoots.find((p) => remotePath.startsWith(p.replace(/\/$/, "") + "/")) ??
    remoteRoots[0] ??
    "";
  const rel = root ? remotePath.slice(root.replace(/\/$/, "").length + 1) : remotePath;

  const parts = rel.split("/").filter(Boolean);
  parts.pop(); // remove filename, keep folders only

  // Skip top-level container folders like "TV Shows", "Series", etc.
  while (parts.length > 0 && GENERIC_TV_FOLDERS.has(parts[0].toLowerCase())) {
    parts.shift();
  }

  let season: number | undefined;
  let showFolder: string | undefined;

  // Check if the deepest folder is a season folder, e.g. "Season 1", "Season 02", "Specials", "S01"
  if (parts.length > 0) {
    const lastFolder = parts[parts.length - 1];
    const seasonMatch =
      lastFolder.match(/^(?:Season|Series|Staffel|Saison)\s*(\d{1,2})$/i) ||
      lastFolder.match(/^S(\d{1,2})$/i);
    const isSpecials = /^(?:Specials?|Season\s*0)$/i.test(lastFolder);

    if (seasonMatch) {
      season = parseInt(seasonMatch[1], 10);
      parts.pop();
    } else if (isSpecials) {
      season = 0;
      parts.pop();
    }
  }

  if (parts.length > 0) {
    showFolder = parts[parts.length - 1];
  }

  let showTitle: string | undefined;
  let year: number | undefined;

  if (showFolder) {
    const yMatch = showFolder.match(/[[(](19\d\d|20\d\d)[\])]/);
    if (yMatch) {
      year = parseInt(yMatch[1], 10);
    }
    showTitle = showFolder
      .replace(/[[(](19\d\d|20\d\d)[\])]/g, "")
      .replace(/\[.*?\]/g, "")
      .replace(/[_.]+/g, " ")
      .trim();
  }

  // Episode and Season extraction from filename
  const stem = filename.replace(/\.[^/.]+$/, "");
  let episode: number | undefined;
  let cleanTitle: string | undefined;

  // 1. S01E02 or S1E2 pattern
  const sMatch = stem.match(/[sS](\d{1,2})[eE](\d{1,2})/);
  if (sMatch) {
    if (season === undefined) season = parseInt(sMatch[1], 10);
    episode = parseInt(sMatch[2], 10);
    const after = stem.slice(sMatch.index! + sMatch[0].length).replace(/^[\s._-]+/, "").trim();
    if (after) {
      cleanTitle = after.replace(/[_.]+/g, " ").replace(/\s{2,}/g, " ").trim();
    }
  } else {
    // 2. 1x02 pattern
    const altMatch = stem.match(/\b(\d{1,2})x(\d{1,2})\b/);
    if (altMatch) {
      if (season === undefined) season = parseInt(altMatch[1], 10);
      episode = parseInt(altMatch[2], 10);
      const after = stem.slice(altMatch.index! + altMatch[0].length).replace(/^[\s._-]+/, "").trim();
      if (after) {
        cleanTitle = after.replace(/[_.]+/g, " ").replace(/\s{2,}/g, " ").trim();
      }
    } else {
      // 3. Just episode number, e.g. "01.mkv" or "01 - Pilot.mkv" or "Episode 1"
      const epOnlyMatch = stem.match(/(?:(?:ep|episode)[._\s-]*)?(\d{1,3})/i);
      if (epOnlyMatch) {
        episode = parseInt(epOnlyMatch[1], 10);
      }
    }
  }

  return {
    showTitle,
    season,
    episode,
    year,
    cleanTitle,
  };
}

// ─── Metadata fetchers (Guaranteed Safe) ────────────────────────────────────

export async function fetchCinemetaMovie(
  title: string,
  year: number | undefined
): Promise<Partial<MediaItem>> {
  try {
    const q = encodeURIComponent(title);
    const resp = await safeFetchApi(
      `https://v3-cinemeta.strem.io/catalog/movie/top/search=${q}.json`
    );
    if (!resp || !resp.ok) return {};
    const data = await resp.json();
    const metas: any[] = data.metas ?? [];
    if (metas.length === 0) return {};

    // Match year if provided, otherwise first result
    let matched = metas[0];
    if (year) {
      const exact = metas.find((m) => {
        const y = parseInt(String(m.releaseInfo || m.year || "").split("-")[0]);
        return y === year;
      });
      if (exact) matched = exact;
    }

    if (!matched?.id) return {};

    let fullMeta: any = matched;
    try {
      const detailResp = await safeFetchApi(
        `https://v3-cinemeta.strem.io/meta/movie/${matched.id}.json`
      );
      if (detailResp && detailResp.ok) {
        const detailData = await detailResp.json();
        if (detailData?.meta) fullMeta = detailData.meta;
      }
    } catch {}

    const rawYear = fullMeta.year || fullMeta.releaseInfo;
    const resYear = rawYear ? parseInt(String(rawYear).split("-")[0]) : year;

    return {
      title: fullMeta.name ?? title,
      year: isNaN(resYear as number) ? year : resYear,
      posterUrl: fullMeta.poster,
      backdropUrl: fullMeta.background,
      overview: fullMeta.description,
      rating: fullMeta.imdbRating ? parseFloat(fullMeta.imdbRating) : undefined,
      metadataId: fullMeta.id,
      metadataSource: "cinemeta" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}

const cinemetaSeriesCache = new Map<string, any>();

export async function fetchCinemetaTv(
  showTitle: string,
  season: number | undefined,
  episode: number | undefined
): Promise<Partial<MediaItem>> {
  try {
    const cacheKey = showTitle.trim().toLowerCase();
    let meta = cinemetaSeriesCache.get(cacheKey);

    if (!meta) {
      const q = encodeURIComponent(showTitle);
      const searchResp = await safeFetchApi(
        `https://v3-cinemeta.strem.io/catalog/series/top/search=${q}.json`
      );
      if (!searchResp || !searchResp.ok) return {};
      const searchData = await searchResp.json();
      const series = searchData.metas?.[0];
      if (!series?.id) return {};

      const detailResp = await safeFetchApi(
        `https://v3-cinemeta.strem.io/meta/series/${series.id}.json`
      );
      if (!detailResp || !detailResp.ok) return {};
      const detailData = await detailResp.json();
      meta = detailData?.meta;
      if (!meta) return {};
      cinemetaSeriesCache.set(cacheKey, meta);
    }

    const showPosterUrl = meta.poster;
    const showBackdropUrl = meta.background;

    let episodeTitle: string | undefined;
    let thumbUrl: string | undefined;
    let episodeOverview: string | undefined;
    let episodeRating: number | undefined;

    if (season !== undefined && episode !== undefined && Array.isArray(meta.videos)) {
      const ep = meta.videos.find(
        (v: any) =>
          Number(v.season) === season &&
          (Number(v.episode) === episode || Number(v.number) === episode)
      );
      if (ep) {
        episodeTitle = ep.name || ep.title;
        thumbUrl = ep.thumbnail;
        episodeOverview = ep.overview || ep.description;
        if (ep.rating) episodeRating = parseFloat(ep.rating);
      }
    }

    const rawYear = meta.year || meta.releaseInfo;
    const yearVal = rawYear ? parseInt(String(rawYear).split("-")[0]) : undefined;

    const resolvedEpisodeTitle = episodeTitle;
    const resolvedTitle =
      resolvedEpisodeTitle ||
      (meta.name && season !== undefined && episode !== undefined
        ? `${meta.name} S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
        : meta.name ?? showTitle);

    return {
      title: resolvedTitle,
      showTitle: meta.name ?? showTitle,
      showId: meta.id,
      showPosterUrl,
      showBackdropUrl,
      showOverview: meta.description,
      posterUrl: thumbUrl ?? showPosterUrl,
      backdropUrl: showBackdropUrl,
      thumbUrl,
      episodeTitle: resolvedEpisodeTitle,
      overview: episodeOverview || meta.description,
      year: yearVal && !isNaN(yearVal) ? yearVal : undefined,
      rating: episodeRating ?? (meta.imdbRating ? parseFloat(meta.imdbRating) : undefined),
      metadataId: meta.id,
      metadataSource: "cinemeta" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}


async function fetchTmdbMovie(
  title: string,
  year: number | undefined,
  apiKey: string
): Promise<Partial<MediaItem>> {
  try {
    const q = encodeURIComponent(title);
    const yearParam = year ? `&year=${year}` : "";
    const resp = await safeFetchApi(
      `https://api.themoviedb.org/3/search/movie?query=${q}${yearParam}&language=en-US&page=1`,
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    if (!resp || !resp.ok) return {};
    const data = await resp.json();
    const r = data.results?.[0];
    if (!r) return {};
    return {
      title: r.title ?? title,
      year: r.release_date ? parseInt(r.release_date.split("-")[0]) : year,
      posterUrl: r.poster_path
        ? `https://image.tmdb.org/t/p/w342${r.poster_path}`
        : undefined,
      backdropUrl: r.backdrop_path
        ? `https://image.tmdb.org/t/p/w780${r.backdrop_path}`
        : undefined,
      overview: r.overview,
      rating: r.vote_average,
      metadataId: String(r.id),
      metadataSource: "tmdb" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}

async function fetchTmdbTv(
  showTitle: string,
  season: number | undefined,
  episode: number | undefined,
  apiKey: string
): Promise<Partial<MediaItem>> {
  try {
    const q = encodeURIComponent(showTitle);
    const searchResp = await safeFetchApi(
      `https://api.themoviedb.org/3/search/tv?query=${q}&language=en-US&page=1`,
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    if (!searchResp || !searchResp.ok) return {};
    const searchData = await searchResp.json();
    const show = searchData.results?.[0];
    if (!show) return {};

    const showPosterUrl = show.poster_path
      ? `https://image.tmdb.org/t/p/w342${show.poster_path}`
      : undefined;
    const showBackdropUrl = show.backdrop_path
      ? `https://image.tmdb.org/t/p/w780${show.backdrop_path}`
      : undefined;

    let episodeTitle: string | undefined;
    let thumbUrl: string | undefined;

    if (season && episode) {
      try {
        const epResp = await safeFetchApi(
          `https://api.themoviedb.org/3/tv/${show.id}/season/${season}/episode/${episode}?language=en-US`,
          { headers: { Authorization: `Bearer ${apiKey}` } }
        );
        if (epResp && epResp.ok) {
          const epData = await epResp.json();
          episodeTitle = epData.name;
          thumbUrl = epData.still_path
            ? `https://image.tmdb.org/t/p/w300${epData.still_path}`
            : undefined;
        }
      } catch {}
    }

    const resolvedEpisodeTitle = episodeTitle;
    const resolvedTitle =
      resolvedEpisodeTitle ||
      (show.name && season !== undefined && episode !== undefined
        ? `${show.name} S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
        : show.name ?? showTitle);

    return {
      title: resolvedTitle,
      showTitle: show.name ?? showTitle,
      showId: String(show.id),
      showPosterUrl,
      showBackdropUrl,
      showOverview: show.overview,
      posterUrl: thumbUrl ?? showPosterUrl,
      backdropUrl: showBackdropUrl,
      thumbUrl,
      episodeTitle: resolvedEpisodeTitle,
      year: show.first_air_date
        ? parseInt(show.first_air_date.split("-")[0])
        : undefined,
      rating: show.vote_average,
      metadataId: String(show.id),
      metadataSource: "tmdb" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}

/** In-memory cache for album metadata so tracks in the same album share 1 network request. */
export const musicAlbumCache = new Map<string, Partial<MediaItem>>();

export function clearMusicAlbumCache() {
  musicAlbumCache.clear();
}

export async function fetchMusicMetadata(
  artist?: string,
  album?: string,
  title?: string
): Promise<Partial<MediaItem>> {
  const cleanArtist = (artist ?? "").trim();
  const cleanAlbum = (album ?? "").trim();
  const cleanTitle = (title ?? "").trim();

  // 1. Album cache check
  const albumKey =
    cleanArtist && cleanAlbum
      ? `${cleanArtist.toLowerCase()}:::${cleanAlbum.toLowerCase()}`
      : null;

  if (albumKey && musicAlbumCache.has(albumKey)) {
    const cached = musicAlbumCache.get(albumKey)!;
    return { ...cached };
  }

  // 2. Primary: iTunes Search API
  try {
    // 2A. Search for Album if both artist and album are available
    if (cleanArtist && cleanAlbum) {
      const itunesAlbumUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(`${cleanArtist} ${cleanAlbum}`)}&entity=album&limit=1`;
      const resp = await safeFetchApi(itunesAlbumUrl);
      if (resp && resp.ok) {
        const data = await resp.json();
        const col = data.results?.[0];
        if (col && (col.collectionName || col.artistName)) {
          const rawPoster = col.artworkUrl100 as string | undefined;
          const posterUrl = rawPoster
            ? rawPoster.replace(/\/\d+x\d+bb\./, "/600x600bb.")
            : undefined;
          const year = col.releaseDate
            ? parseInt(col.releaseDate.split("-")[0])
            : undefined;
          const meta: Partial<MediaItem> = {
            posterUrl,
            year,
            genres: col.primaryGenreName ? [col.primaryGenreName] : undefined,
            artist: col.artistName || cleanArtist,
            album: col.collectionName || cleanAlbum,
            metadataId: String(col.collectionId),
            metadataSource: "itunes" as const,
            metadataConfidence: "high" as const,
          };
          if (albumKey) musicAlbumCache.set(albumKey, meta);
          return meta;
        }
      }
    }

    // 2B. Search for Song/Track (if no album match or album is missing)
    const songQuery = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    if (songQuery.trim()) {
      const itunesSongUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(songQuery)}&media=music&entity=song&limit=1`;
      const resp = await safeFetchApi(itunesSongUrl);
      if (resp && resp.ok) {
        const data = await resp.json();
        const trk = data.results?.[0];
        if (trk) {
          const rawPoster = trk.artworkUrl100 as string | undefined;
          const posterUrl = rawPoster
            ? rawPoster.replace(/\/\d+x\d+bb\./, "/600x600bb.")
            : undefined;
          const year = trk.releaseDate
            ? parseInt(trk.releaseDate.split("-")[0])
            : undefined;
          const duration = trk.trackTimeMillis
            ? Math.round(trk.trackTimeMillis / 1000)
            : undefined;
          const meta: Partial<MediaItem> = {
            posterUrl,
            year,
            duration,
            genres: trk.primaryGenreName ? [trk.primaryGenreName] : undefined,
            artist: trk.artistName || cleanArtist,
            album: trk.collectionName || cleanAlbum,
            trackNumber: trk.trackNumber,
            metadataId: String(trk.trackId),
            metadataSource: "itunes" as const,
            metadataConfidence: "high" as const,
          };
          if (albumKey && posterUrl && !musicAlbumCache.has(albumKey)) {
            musicAlbumCache.set(albumKey, {
              posterUrl,
              year,
              genres: meta.genres,
              artist: meta.artist,
              album: meta.album,
              metadataSource: "itunes" as const,
              metadataConfidence: "high" as const,
            });
          }
          return meta;
        }
      }
    }
  } catch {}

  // 3. Secondary: Deezer Search API
  try {
    if (cleanArtist && cleanAlbum) {
      const deezerAlbumUrl = `https://api.deezer.com/search/album?q=${encodeURIComponent(`${cleanArtist} ${cleanAlbum}`)}&limit=1`;
      const resp = await safeFetchApi(deezerAlbumUrl);
      if (resp && resp.ok) {
        const data = await resp.json();
        const alb = data.data?.[0];
        if (alb) {
          const posterUrl = alb.cover_xl || alb.cover_big || alb.cover_medium;
          const meta: Partial<MediaItem> = {
            posterUrl,
            artist: alb.artist?.name || cleanArtist,
            album: alb.title || cleanAlbum,
            metadataId: String(alb.id),
            metadataSource: "deezer" as const,
            metadataConfidence: "high" as const,
          };
          if (albumKey) musicAlbumCache.set(albumKey, meta);
          return meta;
        }
      }
    }

    const deezerTrackQuery = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    if (deezerTrackQuery.trim()) {
      const deezerTrackUrl = `https://api.deezer.com/search?q=${encodeURIComponent(deezerTrackQuery)}&limit=1`;
      const resp = await safeFetchApi(deezerTrackUrl);
      if (resp && resp.ok) {
        const data = await resp.json();
        const trk = data.data?.[0];
        if (trk) {
          const posterUrl =
            trk.album?.cover_xl || trk.album?.cover_big || trk.album?.cover_medium;
          const meta: Partial<MediaItem> = {
            posterUrl,
            duration: trk.duration,
            artist: trk.artist?.name || cleanArtist,
            album: trk.album?.title || cleanAlbum,
            metadataId: String(trk.id),
            metadataSource: "deezer" as const,
            metadataConfidence: "high" as const,
          };
          if (albumKey && posterUrl && !musicAlbumCache.has(albumKey)) {
            musicAlbumCache.set(albumKey, {
              posterUrl,
              artist: meta.artist,
              album: meta.album,
              metadataSource: "deezer" as const,
              metadataConfidence: "high" as const,
            });
          }
          return meta;
        }
      }
    }
  } catch {}

  // 4. Tertiary Fallback: MusicBrainz
  try {
    const mbQuery = cleanArtist && cleanTitle
      ? `artist:${cleanArtist} AND recording:${cleanTitle}`
      : cleanTitle
      ? `recording:${cleanTitle}`
      : "";
    if (mbQuery) {
      const mbMeta = await fetchMusicBrainz(mbQuery);
      if (mbMeta.posterUrl || mbMeta.metadataId) {
        if (albumKey && mbMeta.posterUrl) {
          musicAlbumCache.set(albumKey, mbMeta);
        }
        return mbMeta;
      }
    }
  } catch {}

  return {};
}

export async function fetchMusicBrainz(title: string): Promise<Partial<MediaItem>> {
  try {
    const resp = await safeFetchApi(
      `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(title)}&limit=1&fmt=json`,
      {
        headers: {
          "User-Agent": "RcloneFlix/0.5.2 (https://github.com/Ashim3000/rcloneflix)",
        },
      }
    );
    if (!resp || !resp.ok) return {};
    const data = await resp.json();
    const r = data.recordings?.[0];
    if (!r) return {};

    const release = r.releases?.[0];
    let posterUrl: string | undefined;
    if (release?.id) {
      try {
        const caaResp = await safeFetchApi(
          `https://coverartarchive.org/release/${release.id}`
        );
        if (caaResp && caaResp.ok) {
          const caaData = await caaResp.json();
          posterUrl =
            caaData.images?.[0]?.thumbnails?.["500"] ??
            caaData.images?.[0]?.thumbnails?.["250"] ??
            caaData.images?.[0]?.thumbnails?.small ??
            caaData.images?.[0]?.image;
        }
      } catch {}
    }

    return {
      title: r.title ?? title,
      artist: r["artist-credit"]?.[0]?.name,
      album: release?.title,
      year: release?.date ? parseInt(release.date.split("-")[0]) : undefined,
      posterUrl,
      metadataId: r.id,
      metadataSource: "musicbrainz" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}

async function fetchOpenLibrary(
  bookTitle: string,
  author?: string
): Promise<Partial<MediaItem>> {
  try {
    const authorParam = author ? `&author=${encodeURIComponent(author)}` : "";
    const resp = await safeFetchApi(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(bookTitle)}${authorParam}&limit=1`
    );
    if (!resp || !resp.ok) return {};
    const data = await resp.json();
    const r = data.docs?.[0];
    if (!r) return {};
    const coverId = r.cover_i;
    return {
      title: bookTitle,
      author: author ?? r.author_name?.[0],
      artist: author ?? r.author_name?.[0],
      year: r.first_publish_year,
      posterUrl: coverId
        ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`
        : undefined,
      overview: r.first_sentence
        ? Array.isArray(r.first_sentence)
          ? r.first_sentence[0]
          : r.first_sentence
        : undefined,
      metadataId: r.key,
      metadataSource: "openlibrary" as const,
      metadataConfidence: "high" as const,
    };
  } catch {
    return {};
  }
}

export async function fetchThePornDbMetadata(
  title: string,
  rawFilename: string,
  apiKey: string
): Promise<Partial<MediaItem>> {
  if (!apiKey) return {};
  try {
    let resp = await safeFetchApi(
      `https://api.theporndb.net/scenes?q=${encodeURIComponent(title)}`,
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    let data = resp && resp.ok ? await resp.json() : null;
    let scene = data?.data?.[0];

    // Fallback: search raw filename stem if parsed title yielded no results
    const stem = rawFilename.replace(/\.[^/.]+$/, "");
    if (!scene && stem && stem !== title) {
      resp = await safeFetchApi(
        `https://api.theporndb.net/scenes?q=${encodeURIComponent(stem)}`,
        { headers: { Authorization: `Bearer ${apiKey}` } }
      );
      if (resp && resp.ok) {
        data = await resp.json();
        scene = data?.data?.[0];
      }
    }

    if (scene) {
      const poster =
        scene.poster ??
        scene.posters?.large ??
        scene.posters?.medium ??
        scene.posters?.small ??
        scene.posters?.full ??
        (Array.isArray(scene.posters)
          ? (typeof scene.posters[0] === "string" ? scene.posters[0] : scene.posters[0]?.url)
          : undefined);
      const backdrop =
        scene.background?.large ??
        scene.background?.full ??
        scene.background?.medium;
      const parsedYear = scene.date ? parseInt(scene.date.substring(0, 4), 10) : undefined;
      return {
        title: scene.title ?? title,
        posterUrl: poster,
        backdropUrl: backdrop,
        overview: scene.description,
        year: isNaN(parsedYear as number) ? undefined : parsedYear,
        duration: typeof scene.duration === "number" ? scene.duration : undefined,
        genres: Array.isArray(scene.tags) ? scene.tags.map((t: any) => t.name).filter(Boolean) : undefined,
        metadataId: String(scene.id),
        metadataSource: "theporndb",
        metadataConfidence: "high",
      };
    }
  } catch {}
  return {};
}

// ─── Single File Processor (Fail-Safe) ───────────────────────────────────────

async function processSingleFile(
  file: DiscoveredFile,
  library: Library,
  apiKeys: { tmdb: string; theporndb: string },
  skipMetadata = false
): Promise<MediaItem> {
  let parsed: ParsedTitle = { title: file.filename, is_episode: false };
  let id = file.remote_path;

  try {
    parsed = await invoke("parse_media_filename", { filename: file.filename });
  } catch {}

  try {
    id = await invoke("hash_remote_path", { remotePath: file.remote_path });
  } catch {}

  const baseItem: MediaItem = {
    id,
    libraryId: library.id,
    libraryType: library.type,
    remotePath: file.remote_path,
    filename: file.filename,
    title: parsed.title || file.filename,
    year: parsed.year,
    season: parsed.season,
    episode: parsed.episode,
    addedAt: Date.now(),
    lastScannedAt: Date.now(),
    metadataConfidence: "low",
  };

  // Path-derived music tags are free and reliable; apply them always so the
  // library is organised even before (or without) an online match.
  if (library.type === "music") {
    const info = extractMusicInfo(file.remote_path, file.filename, library.remotePaths);
    baseItem.title = info.title;
    baseItem.artist = info.artist;
    baseItem.album = info.album;
    baseItem.trackNumber = info.trackNumber;
    baseItem.year = info.year ?? baseItem.year;
  } else if (library.type === "tv") {
    const tvInfo = extractTvInfo(file.remote_path, file.filename, library.remotePaths);
    baseItem.season = parsed.season ?? tvInfo.season;
    baseItem.episode = parsed.episode ?? tvInfo.episode;
    baseItem.showTitle = tvInfo.showTitle || (parsed.title && !/^[sS]\d{1,2}[eE]\d{1,2}/i.test(parsed.title) ? parsed.title : undefined);
    if (tvInfo.year && !baseItem.year) baseItem.year = tvInfo.year;
    if (tvInfo.cleanTitle && !baseItem.episodeTitle) baseItem.episodeTitle = tvInfo.cleanTitle;

    if (baseItem.season !== undefined && baseItem.episode !== undefined) {
      baseItem.title = `${baseItem.showTitle || "TV"} - S${String(baseItem.season).padStart(2, "0")}E${String(baseItem.episode).padStart(2, "0")}`;
    } else if (baseItem.showTitle) {
      baseItem.title = baseItem.showTitle;
    }
  }

  let meta: Partial<MediaItem> = {};

  if (skipMetadata) {
    // Discovery pass: local parsing only, no network. Metadata is filled in
    // afterwards so a huge library cannot starve the ones behind it.
    if (library.type === "books" || library.type === "audiobooks") {
      const bookInfo = extractBookInfo(file.remote_path, file.filename, library.remotePaths);
      baseItem.title = bookInfo.title;
      baseItem.album = bookInfo.album;
      baseItem.author = bookInfo.author;
      baseItem.artist = bookInfo.author;
      if (bookInfo.year) baseItem.year = bookInfo.year;
    }
    return baseItem;
  }

  if (library.type === "books" || library.type === "audiobooks") {
    const bookInfo = extractBookInfo(file.remote_path, file.filename, library.remotePaths);
    baseItem.title = bookInfo.title;
    baseItem.album = bookInfo.album;
    baseItem.author = bookInfo.author;
    baseItem.artist = bookInfo.author;
    if (bookInfo.year) baseItem.year = bookInfo.year;

    meta = await fetchOpenLibrary(
      bookInfo.album || bookInfo.title,
      bookInfo.author
    );
  } else {
    try {
      if (library.type === "movies") {
        meta = await fetchCinemetaMovie(parsed.title, parsed.year);
        if (!meta.posterUrl && apiKeys.tmdb) {
          meta = await fetchTmdbMovie(parsed.title, parsed.year, apiKeys.tmdb);
        }
      } else if (library.type === "tv") {
        const showQuery =
          parsed.title && parsed.title.length > 1 && !/^[sS]\d{1,2}[eE]\d{1,2}/i.test(parsed.title)
            ? parsed.title
            : baseItem.showTitle || parsed.title || file.filename;
        const seasonVal = baseItem.season ?? parsed.season;
        const episodeVal = baseItem.episode ?? parsed.episode;

        meta = await fetchCinemetaTv(showQuery, seasonVal, episodeVal);
        if (!meta.showPosterUrl && !meta.posterUrl && apiKeys.tmdb) {
          meta = await fetchTmdbTv(
            showQuery,
            seasonVal,
            episodeVal,
            apiKeys.tmdb
          );
        }
      } else if (library.type === "music") {
        const musicMeta = await fetchMusicMetadata(
          baseItem.artist,
          baseItem.album,
          baseItem.title
        );
        meta = {
          posterUrl: musicMeta.posterUrl,
          duration: musicMeta.duration ?? baseItem.duration,
          year: baseItem.year ?? musicMeta.year,
          genres: musicMeta.genres,
          metadataId: musicMeta.metadataId,
          metadataSource: musicMeta.metadataSource,
          metadataConfidence: musicMeta.posterUrl ? "high" : "low",
          artist: baseItem.artist ?? musicMeta.artist,
          album: baseItem.album ?? musicMeta.album,
          trackNumber: baseItem.trackNumber ?? musicMeta.trackNumber,
        };
      } else if (library.type === "adult" && apiKeys.theporndb) {
        meta = await fetchThePornDbMetadata(parsed.title, file.filename, apiKeys.theporndb);
      }
    } catch {}
  }

  return { ...baseItem, ...meta };
}

// ─── Main scan (Guaranteed Completion & Local Persistence) ─────────────────

export async function scanLibrary(
  library: Library,
  apiKeys: { tmdb: string; theporndb: string },
  options: { skipMetadata?: boolean } = {}
) {
  const currentStatus = useAppStore.getState().scanState.status;
  if (currentStatus === "scanning") return;

  isQuotaExceeded = false;
  throttledHosts.clear();

  const store = useAppStore.getState();
  const {
    rcloneConfigPath,
    mediaItems,
    setScanState,
    bulkUpsertMediaItems,
    removeMediaItem,
  } = store;

  log.info("scan", `starting "${library.name}" (${library.remotePaths.join(", ")})`);

  setScanState({
    status: "scanning",
    currentLibrary: library.name,
    progress: 0,
    newItemsFound: 0,
    lastError: undefined,
  });

  try {
    const allNewFiles: LibraryScanResult["new_files"] = [];
    const allRemovedPaths: string[] = [];
    const pathErrors: string[] = [];

    for (const remotePath of library.remotePaths) {
      try {
        const prefix = remotePath.replace(/\/$/, "") + "/";
        const pathKnownPaths = Object.values(mediaItems)
          .filter((i) => i.libraryId === library.id && (i.remotePath.startsWith(prefix) || i.remotePath === remotePath))
          .map((i) => i.remotePath);

        const result: LibraryScanResult = await invoke("scan_library_files", {
          configPath: rcloneConfigPath,
          remotePath,
          libraryId: library.id,
          knownPaths: pathKnownPaths,
        });
        allNewFiles.push(...result.new_files);
        allRemovedPaths.push(...result.removed_paths);
      } catch (err) {
        // Previously a console.warn nobody saw — a broken remote looked like an
        // empty library. Record it and tell the user which path failed.
        const msg = err instanceof Error ? err.message : String(err);
        log.error("scan", `listing failed for ${remotePath}: ${msg}`);
        pathErrors.push(`${remotePath}: ${msg}`);
      }
    }

    // Remove deleted files locally. Index by path first so this is O(n),
    // not a linear scan of the whole library per removed file.
    if (allRemovedPaths.length > 0) {
      const byPath = new Map(
        Object.values(mediaItems).map((i) => [i.remotePath, i])
      );
      for (const removedPath of allRemovedPaths) {
        const item = byPath.get(removedPath);
        if (item) removeMediaItem(item.id);
      }
    }

    const total = allNewFiles.length;
    let newItemCount = 0;

    // Metadata lookups are rate limited, so keep those batches small; the
    // discovery pass does no network I/O and is dominated by store/SQLite
    // round trips, so it batches far larger (15k music files was ~2,000
    // separate store updates and re-renders at a batch size of 5).
    const BATCH_SIZE = options.skipMetadata ? 250 : 5;
    for (let i = 0; i < allNewFiles.length; i += BATCH_SIZE) {
      const batch = allNewFiles.slice(i, i + BATCH_SIZE);
      const processedBatch = await Promise.all(
        batch.map((file) => processSingleFile(file, library, apiKeys, options.skipMetadata))
      );

      newItemCount += processedBatch.length;

      setScanState({
        progress: Math.round(((i + batch.length) / Math.max(total, 1)) * 100),
        newItemsFound: newItemCount,
      });

      // Persist only this batch — re-writing every item found so far turned
      // a large scan into O(n²) serialisations of the whole store.
      bulkUpsertMediaItems(processedBatch);
    }

    setScanState({
      status: "idle",
      progress: 100,
      lastScanAt: Date.now(),
      newItemsFound: newItemCount,
      currentLibrary: undefined,
    });

    if (pathErrors.length > 0) {
      setScanState({ status: "error", lastError: pathErrors.join("; ") });
      log.error("scan", `"${library.name}" finished with errors: ${pathErrors.join("; ")}`);
      useToastStore
        .getState()
        .addToast(`${library.name}: ${pathErrors[0]}`, "error", 9000);
      return { newItems: newItemCount, estimatedQuotaExceeded: isQuotaExceeded, failed: true };
    }

    const msg = isQuotaExceeded
      ? `Scan complete — ${newItemCount} items saved (API rate-limit hit, used local titles)`
      : `${library.name}: ${newItemCount} new item${newItemCount !== 1 ? "s" : ""}`;

    log.info("scan", `"${library.name}" complete — ${newItemCount} new items`);
    useToastStore.getState().addToast(msg, isQuotaExceeded ? "info" : "success");

    return { newItems: newItemCount, estimatedQuotaExceeded: isQuotaExceeded, failed: false };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : String(e);
    log.error("scan", `"${library.name}" threw: ${errorMessage}`);
    setScanState({
      status: "error",
      lastError: errorMessage,
      currentLibrary: undefined,
    });
    useToastStore
      .getState()
      .addToast(`Scan error: ${errorMessage}`, "error", 6000);
    return { newItems: 0, estimatedQuotaExceeded: isQuotaExceeded, failed: true };
  }
}

function mergeEnrichedItem(existing: MediaItem, fresh: Partial<MediaItem>): MediaItem {
  return {
    ...existing,
    ...fresh,
    title: fresh.title || existing.title,
    posterUrl: fresh.posterUrl || existing.posterUrl,
    thumbUrl: fresh.thumbUrl || existing.thumbUrl,
    backdropUrl: fresh.backdropUrl || existing.backdropUrl,
    showPosterUrl: fresh.showPosterUrl || existing.showPosterUrl,
    showBackdropUrl: fresh.showBackdropUrl || existing.showBackdropUrl,
    showOverview: fresh.showOverview || existing.showOverview,
    overview: fresh.overview || existing.overview,
    year: fresh.year ?? existing.year,
    rating: fresh.rating ?? existing.rating,
    genres: fresh.genres && fresh.genres.length > 0 ? fresh.genres : existing.genres,
    artist: fresh.artist || existing.artist,
    album: fresh.album || existing.album,
    author: fresh.author || existing.author,
    episodeTitle: fresh.episodeTitle || existing.episodeTitle,
    metadataConfidence:
      fresh.metadataConfidence === "high" || !existing.metadataConfidence
        ? (fresh.metadataConfidence ?? existing.metadataConfidence)
        : existing.metadataConfidence,
    metadataSource: fresh.metadataSource || existing.metadataSource,
    metadataId: fresh.metadataId || existing.metadataId,
    id: existing.id,
    libraryId: existing.libraryId,
    remotePath: existing.remotePath,
    filename: existing.filename,
    addedAt: existing.addedAt,
    lastScannedAt: Date.now(),
  };
}

/**
 * Re-fetch online metadata for existing items in a library.
 * Useful when metadata sources improve (e.g. Cinemeta, iTunes) or when initial
 * discovery occurred without complete metadata.
 */
export async function refreshLibraryMetadata(
  library: Library,
  apiKeys: { tmdb: string; theporndb: string },
  forceAll: boolean = true
): Promise<void> {
  const currentStatus = useAppStore.getState().scanState.status;
  if (currentStatus === "scanning") return;

  isQuotaExceeded = false;
  throttledHosts.clear();
  clearMusicAlbumCache();

  const { mediaItems, setScanState, bulkUpsertMediaItems } = useAppStore.getState();

  const pending = Object.values(mediaItems).filter((i) => {
    if (i.libraryId !== library.id) return false;
    if (forceAll) return i.metadataConfidence !== "manual";
    return i.metadataConfidence !== "high" && i.metadataConfidence !== "manual";
  });

  if (pending.length === 0) {
    useToastStore
      .getState()
      .addToast(`No items to refresh in "${library.name}"`, "info", 4000);
    return;
  }

  log.info("scan", `refreshing metadata for ${pending.length} items in "${library.name}"`);
  setScanState({
    status: "scanning",
    currentLibrary: `${library.name} (refreshing metadata)`,
    progress: 0,
    lastError: undefined,
  });

  const BATCH = 5;
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    const enriched = await Promise.all(
      batch.map((item) =>
        processSingleFile(
          {
            remote_path: item.remotePath,
            filename: item.filename,
            size: 0,
            is_dir: false,
            mime_type: null,
          },
          library,
          apiKeys,
          false
        ).then((fresh) => mergeEnrichedItem(item, fresh))
      )
    );
    await bulkUpsertMediaItems(enriched);
    const completed = Math.min(i + batch.length, pending.length);
    setScanState({
      progress: Math.round((completed / pending.length) * 100),
    });
  }

  setScanState({
    status: "idle",
    currentLibrary: undefined,
    lastScanAt: Date.now(),
    progress: 100,
  });

  useToastStore
    .getState()
    .addToast(
      `Metadata refreshed for "${library.name}" (${pending.length} items)`,
      "success",
      5000
    );
  log.info("scan", `metadata refresh for "${library.name}" complete`);
}

async function enrichLibrary(
  library: Library,
  apiKeys: { tmdb: string; theporndb: string }
): Promise<void> {
  return refreshLibraryMetadata(library, apiKeys, false);
}

/**
 * In-flight guard for full scans.
 *
 * Without this, a second scanAllLibraries (startup auto-scan racing the sidebar
 * button) sees status === "scanning" on every library and short-circuits each
 * one, so the run silently completes having scanned almost nothing — the
 * symptom being later libraries like TV Shows staying permanently empty.
 */
let fullScanInFlight: Promise<void> | null = null;

export function scanAllLibraries(): Promise<void> {
  if (fullScanInFlight) {
    log.info("scan", "full scan already running — ignoring duplicate request");
    return fullScanInFlight;
  }
  fullScanInFlight = runFullScan().finally(() => {
    fullScanInFlight = null;
  });
  return fullScanInFlight;
}

async function runFullScan() {
  const { libraries, tmdbApiKey, thePornDbApiKey } = useAppStore.getState();

  const apiKeys = { tmdb: tmdbApiKey, theporndb: thePornDbApiKey };
  const failed: string[] = [];
  throttledHosts.clear();
  clearMusicAlbumCache();
  log.info("scan", `full scan of ${libraries.length} libraries`);

  // Phase 1: discover files everywhere before fetching any metadata.
  //
  // Metadata lookups are rate limited to ~120ms each, so a 15k-track music
  // library used to hold the run for the best part of an hour and libraries
  // behind it in the list (TV Shows) never appeared at all. Listing is fast —
  // seconds per library — so do all of it first and every library populates
  // straight away, even if artwork arrives later.
  for (const library of libraries) {
    try {
      await scanLibrary(library, apiKeys, { skipMetadata: true });
    } catch (e) {
      log.error("scan", `discovery failed for "${library.name}": ${e}`);
    }
    if (useAppStore.getState().scanState.status === "scanning") {
      useAppStore.getState().setScanState({ status: "idle", currentLibrary: undefined });
    }
  }
  log.info("scan", "discovery pass complete; starting metadata pass");

  // Phase 2: fill in metadata for anything still unmatched.
  for (const library of libraries) {
    try {
      await enrichLibrary(library, apiKeys);
    } catch (e) {
      log.error("scan", `enrichment failed for "${library.name}": ${e}`);
      failed.push(library.name);
    }
  }

  if (failed.length > 0) {
    useToastStore
      .getState()
      .addToast(
        `Scan finished, but these libraries failed: ${failed.join(", ")}`,
        "error",
        8000
      );
  }
}

export function listenScanProgress(cb: (event: unknown) => void) {
  return listen("scan-progress", (event) => cb(event.payload));
}
