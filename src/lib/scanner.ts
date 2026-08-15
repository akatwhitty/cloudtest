import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStore, type MediaItem, type Library } from "../store/appStore";
import { useToastStore } from "../store/toastStore";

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

function extractBookInfo(
  remotePath: string,
  filename: string
): { title: string; album: string; author?: string } {
  const parts = remotePath.split("/").filter(Boolean);
  const fileNameNoExt = filename.replace(/\.[^/.]+$/, "");

  const cleanTitle = fileNameNoExt
    .replace(/^(\d+[\s._-]+|chapter[\s._-]+\d+[\s._-]*)/i, "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .trim();

  let album = cleanTitle || fileNameNoExt;
  let author: string | undefined = undefined;

  if (parts.length >= 3) {
    album = parts[parts.length - 2];
    author = parts[parts.length - 3];
  } else if (parts.length === 2) {
    album = parts[parts.length - 2];
  }

  return {
    title: cleanTitle || fileNameNoExt,
    album,
    author,
  };
}

// ─── Metadata fetchers (Guaranteed Safe) ────────────────────────────────────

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

    return {
      showTitle: show.name ?? showTitle,
      showId: String(show.id),
      showPosterUrl,
      showBackdropUrl,
      showOverview: show.overview,
      posterUrl: thumbUrl ?? showPosterUrl,
      backdropUrl: showBackdropUrl,
      thumbUrl,
      episodeTitle,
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

async function fetchMusicBrainz(title: string): Promise<Partial<MediaItem>> {
  try {
    const resp = await safeFetchApi(
      `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(title)}&limit=1&fmt=json`,
      {
        headers: {
          "User-Agent": "RcloneFlix/0.1 (https://github.com/Ashim3000/rcloneflix)",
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

// ─── Single File Processor (Fail-Safe) ───────────────────────────────────────

async function processSingleFile(
  file: DiscoveredFile,
  library: Library,
  apiKeys: { tmdb: string; theporndb: string }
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

  let meta: Partial<MediaItem> = {};

  if (library.type === "books" || library.type === "audiobooks") {
    const bookInfo = extractBookInfo(file.remote_path, file.filename);
    baseItem.title = bookInfo.title;
    baseItem.album = bookInfo.album;
    baseItem.author = bookInfo.author;
    baseItem.artist = bookInfo.author;

    if (!isQuotaExceeded) {
      meta = await fetchOpenLibrary(
        bookInfo.album || bookInfo.title,
        bookInfo.author
      );
    }
  } else if (!isQuotaExceeded) {
    try {
      if (library.type === "movies" && apiKeys.tmdb) {
        meta = await fetchTmdbMovie(parsed.title, parsed.year, apiKeys.tmdb);
      } else if (library.type === "tv" && apiKeys.tmdb) {
        meta = await fetchTmdbTv(
          parsed.title,
          parsed.season,
          parsed.episode,
          apiKeys.tmdb
        );
      } else if (library.type === "music") {
        meta = await fetchMusicBrainz(parsed.title);
      } else if (library.type === "adult" && apiKeys.theporndb) {
        const resp = await safeFetchApi(
          `https://theporndb.net/api/scenes?q=${encodeURIComponent(parsed.title)}`,
          { headers: { Authorization: `Bearer ${apiKeys.theporndb}` } }
        );
        if (resp && resp.ok) {
          const data = await resp.json();
          const scene = data.data?.[0];
          if (scene) {
            meta = {
              title: scene.title ?? parsed.title,
              posterUrl: scene.posters?.[0]?.url,
              overview: scene.description,
              metadataId: String(scene.id),
              metadataSource: "theporndb",
              metadataConfidence: "high",
            };
          }
        }
      }
    } catch {}
  }

  return { ...baseItem, ...meta };
}

// ─── Main scan (Guaranteed Completion & Local Persistence) ─────────────────

export async function scanLibrary(
  library: Library,
  apiKeys: { tmdb: string; theporndb: string }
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

  setScanState({
    status: "scanning",
    currentLibrary: library.name,
    progress: 0,
    newItemsFound: 0,
  });

  try {
    const allNewFiles: LibraryScanResult["new_files"] = [];
    const allRemovedPaths: string[] = [];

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
        console.warn(`Failed listing remote path ${remotePath}:`, err);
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

    // Parallel batch processing with fail-safe isolation
    const BATCH_SIZE = 5;
    for (let i = 0; i < allNewFiles.length; i += BATCH_SIZE) {
      const batch = allNewFiles.slice(i, i + BATCH_SIZE);
      const processedBatch = await Promise.all(
        batch.map((file) => processSingleFile(file, library, apiKeys))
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

    const msg = isQuotaExceeded
      ? `Scan complete — ${newItemCount} items saved (API rate-limit hit, used local titles)`
      : `Scan complete — ${newItemCount} new item${newItemCount !== 1 ? "s" : ""} saved locally`;

    useToastStore.getState().addToast(msg, isQuotaExceeded ? "info" : "success");

    return { newItems: newItemCount, estimatedQuotaExceeded: isQuotaExceeded };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : String(e);
    setScanState({
      status: "error",
      lastError: errorMessage,
      currentLibrary: undefined,
    });
    useToastStore
      .getState()
      .addToast(`Scan error: ${errorMessage}`, "error", 6000);
    return { newItems: 0, removed: 0 };
  }
}

export async function scanAllLibraries() {
  const { libraries, tmdbApiKey, thePornDbApiKey, scanState } =
    useAppStore.getState();
  if (scanState.status === "scanning") return;
  const apiKeys = { tmdb: tmdbApiKey, theporndb: thePornDbApiKey };
  for (const library of libraries) {
    await scanLibrary(library, apiKeys);
  }
}

export function listenScanProgress(cb: (event: unknown) => void) {
  return listen("scan-progress", (event) => cb(event.payload));
}
