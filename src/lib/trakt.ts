import { useAppStore, type MediaItem } from "../store/appStore";

const TRAKT_API_BASE = "https://api.trakt.tv";
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

function getTraktHeaders(clientId: string, accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "trakt-api-version": "2",
    "trakt-api-key": clientId.trim(),
  };
  if (accessToken && accessToken.trim()) {
    headers["Authorization"] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}

/** Helper to derive poster URL from IMDB or TMDB ID */
function getPosterUrlForTraktItem(ids: { imdb?: string; tmdb?: number }): string | undefined {
  if (ids.imdb) {
    return `https://images.metahub.space/poster/medium/${ids.imdb}/img`;
  }
  return undefined;
}

export type TraktScrobbleAction = "start" | "pause" | "stop";

/**
 * Scrobble playback activity to Trakt.
 * Only sends data if:
 * 1. Trakt integration is enabled
 * 2. Scrobbling toggle is enabled
 * 3. Client ID and Access Token are provided
 */
export async function traktScrobble(
  action: TraktScrobbleAction,
  item: MediaItem,
  progressPercent: number
): Promise<boolean> {
  const { traktSettings } = useAppStore.getState();
  if (
    !traktSettings.enabled ||
    !traktSettings.scrobbleEnabled ||
    !traktSettings.clientId ||
    !traktSettings.accessToken
  ) {
    return false;
  }

  const progress = Math.min(100, Math.max(0, Math.round(progressPercent)));
  const headers = getTraktHeaders(traktSettings.clientId, traktSettings.accessToken);

  let body: Record<string, any>;
  if (item.libraryType === "tv" || item.season != null) {
    body = {
      show: {
        title: item.showTitle || item.title,
        ...(item.year ? { year: item.year } : {}),
      },
      episode: {
        season: item.season ?? 1,
        number: item.episode ?? 1,
        title: item.episodeTitle,
      },
      progress,
    };
  } else {
    body = {
      movie: {
        title: item.title,
        ...(item.year ? { year: item.year } : {}),
        ...(item.metadataId && !isNaN(Number(item.metadataId))
          ? { ids: { tmdb: Number(item.metadataId) } }
          : {}),
      },
      progress,
    };
  }

  try {
    const res = await fetch(`${TRAKT_API_BASE}/scrobble/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch (err) {
    console.warn(`Trakt scrobble ${action} failed:`, err);
    return false;
  }
}

/**
 * Refresh Trakt discovery lists (Trending Movies, Anticipated Movies, Trending Shows, Anticipated Shows).
 * Strictly throttled to 1 batch of 4 API calls per 48 hours unless force=true.
 */
export async function refreshTraktDiscovery(force = false): Promise<boolean> {
  const { traktSettings, setTraktDiscoveryData } = useAppStore.getState();

  if (
    !traktSettings.enabled ||
    !traktSettings.discoveryShelvesEnabled ||
    !traktSettings.clientId
  ) {
    return false;
  }

  const now = Date.now();
  if (
    !force &&
    traktSettings.lastDiscoveryFetchAt &&
    now - traktSettings.lastDiscoveryFetchAt < FORTY_EIGHT_HOURS_MS
  ) {
    return false; // Still within 48-hour window
  }

  const headers = getTraktHeaders(traktSettings.clientId, traktSettings.accessToken);

  try {
    const [trendMovRes, anticMovRes, trendShowRes, anticShowRes] = await Promise.all([
      fetch(`${TRAKT_API_BASE}/movies/trending?limit=15&extended=full`, { headers }),
      fetch(`${TRAKT_API_BASE}/movies/anticipated?limit=15&extended=full`, { headers }),
      fetch(`${TRAKT_API_BASE}/shows/trending?limit=15&extended=full`, { headers }),
      fetch(`${TRAKT_API_BASE}/shows/anticipated?limit=15&extended=full`, { headers }),
    ]);

    const trendingMovies = trendMovRes.ok
      ? mapTraktMoviesToMediaItems(await trendMovRes.json(), "trending")
      : traktSettings.trendingMovies || [];

    const anticipatedMovies = anticMovRes.ok
      ? mapTraktMoviesToMediaItems(await anticMovRes.json(), "anticipated")
      : traktSettings.anticipatedMovies || [];

    const trendingShows = trendShowRes.ok
      ? mapTraktShowsToMediaItems(await trendShowRes.json(), "trending")
      : traktSettings.trendingShows || [];

    const anticipatedShows = anticShowRes.ok
      ? mapTraktShowsToMediaItems(await anticShowRes.json(), "anticipated")
      : traktSettings.anticipatedShows || [];

    setTraktDiscoveryData({
      trendingMovies,
      anticipatedMovies,
      trendingShows,
      anticipatedShows,
      lastDiscoveryFetchAt: now,
    });

    return true;
  } catch (err) {
    console.warn("Trakt discovery refresh failed:", err);
    return false;
  }
}

function mapTraktMoviesToMediaItems(data: any[], shelfType: string): MediaItem[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((entry, i) => {
      const m = entry.movie || entry;
      if (!m || !m.title) return null;
      const posterUrl = getPosterUrlForTraktItem(m.ids || {});
      const item: MediaItem = {
        id: `trakt-movie-${m.ids?.trakt || m.ids?.imdb || m.title}`,
        libraryId: "trakt-discovery",
        libraryType: "movies",
        remotePath: "",
        filename: `${m.title}.mp4`,
        title: m.title,
        year: m.year,
        overview: m.overview,
        rating: m.rating ? Math.round(m.rating * 10) / 10 : undefined,
        genres: m.genres,
        posterUrl,
        badge: shelfType === "trending" ? `${entry.watchers || 0} watching` : `${entry.list_count || 0} anticipated`,
        subtitle: m.year ? String(m.year) : undefined,
        addedAt: Date.now() - i * 1000,
        lastScannedAt: Date.now(),
        metadataSource: "tmdb",
        metadataConfidence: "high",
      };
      return item;
    })
    .filter((item): item is MediaItem => item !== null);
}

function mapTraktShowsToMediaItems(data: any[], shelfType: string): MediaItem[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((entry, i) => {
      const s = entry.show || entry;
      if (!s || !s.title) return null;
      const posterUrl = getPosterUrlForTraktItem(s.ids || {});
      const item: MediaItem = {
        id: `trakt-show-${s.ids?.trakt || s.ids?.imdb || s.title}`,
        libraryId: "trakt-discovery",
        libraryType: "tv",
        remotePath: "",
        filename: `${s.title}.mkv`,
        title: s.title,
        showTitle: s.title,
        showId: String(s.ids?.trakt || s.ids?.tmdb || s.title),
        year: s.year,
        overview: s.overview,
        rating: s.rating ? Math.round(s.rating * 10) / 10 : undefined,
        genres: s.genres,
        posterUrl,
        showPosterUrl: posterUrl,
        badge: shelfType === "trending" ? `${entry.watchers || 0} watching` : `${entry.list_count || 0} anticipated`,
        subtitle: s.year ? String(s.year) : undefined,
        addedAt: Date.now() - i * 1000,
        lastScannedAt: Date.now(),
        groupType: "show",
        metadataSource: "tmdb",
        metadataConfidence: "high",
      };
      return item;
    })
    .filter((item): item is MediaItem => item !== null);
}
