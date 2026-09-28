import { useAppStore, type MediaItem } from "../store/appStore";

const SIMKL_API_BASE = "https://api.simkl.com";
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

function getSimklHeaders(clientId: string, accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "simkl-api-key": clientId.trim(),
  };
  if (accessToken && accessToken.trim()) {
    headers["Authorization"] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}

export type SimklScrobbleAction = "start" | "pause" | "stop";

/**
 * Scrobble playback activity to Simkl (100% free scrobbler, no VIP required).
 * Only sends data if:
 * 1. Integration is enabled
 * 2. Scrobbling toggle is enabled
 * 3. Client ID and Access Token are provided
 */
export async function simklScrobble(
  action: SimklScrobbleAction,
  item: MediaItem,
  progressPercent: number
): Promise<boolean> {
  const { traktSettings } = useAppStore.getState();
  if (
    !traktSettings?.enabled ||
    !traktSettings?.scrobbleEnabled ||
    !traktSettings?.clientId ||
    !traktSettings?.accessToken
  ) {
    return false;
  }

  const progress = Math.min(100, Math.max(0, Math.round(progressPercent)));
  const headers = getSimklHeaders(traktSettings.clientId, traktSettings.accessToken);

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
    const res = await fetch(`${SIMKL_API_BASE}/scrobble/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch (err) {
    console.warn(`Simkl scrobble ${action} failed:`, err);
    return false;
  }
}

/**
 * Refresh free Simkl discovery lists (Trending Movies, Trending Shows).
 * Strictly throttled to 1 refresh per 48 hours unless force=true.
 */
export async function refreshSimklDiscovery(force = false): Promise<boolean> {
  const { traktSettings, setTraktDiscoveryData, setTraktSettings } = useAppStore.getState();

  const clientId = traktSettings?.clientId?.trim();
  if (!clientId) {
    return false;
  }

  // If user explicitly switched discovery shelves OFF, and it's not a forced manual refresh, skip
  if (!force && traktSettings?.discoveryShelvesEnabled === false) {
    return false;
  }

  const now = Date.now();
  if (
    !force &&
    traktSettings?.lastDiscoveryFetchAt &&
    now - traktSettings.lastDiscoveryFetchAt < FORTY_EIGHT_HOURS_MS
  ) {
    return true;
  }

  const headers = getSimklHeaders(clientId, traktSettings?.accessToken);

  try {
    const [moviesRes, showsRes] = await Promise.all([
      fetch(`${SIMKL_API_BASE}/movies/trending?extended=overview`, { headers }),
      fetch(`${SIMKL_API_BASE}/tv/trending?extended=overview`, { headers }),
    ]);

    if (!moviesRes.ok || !showsRes.ok) {
      console.warn("Failed fetching Simkl discovery lists:", {
        moviesStatus: moviesRes.status,
        showsStatus: showsRes.status,
      });
      return false;
    }

    const moviesJson = await moviesRes.json();
    const showsJson = await showsRes.json();

    const trendingMovies: MediaItem[] = (Array.isArray(moviesJson) ? moviesJson : []).map(
      (m: any, idx: number) => ({
        id: `simkl-mv-${m.ids?.simkl || m.ids?.tmdb || idx}`,
        title: m.title,
        libraryId: "discovery",
        remotePath: "",
        filename: m.title,
        year: m.year,
        overview: m.overview,
        posterUrl: m.poster ? `https://simkl.in/posters/${m.poster}_m.jpg` : undefined,
        genres: m.genres || [],
        libraryType: "movies",
        addedAt: now - idx * 1000,
        lastScannedAt: now,
      })
    );

    const trendingShows: MediaItem[] = (Array.isArray(showsJson) ? showsJson : []).map(
      (s: any, idx: number) => ({
        id: `simkl-tv-${s.ids?.simkl || s.ids?.tmdb || idx}`,
        title: s.title,
        libraryId: "discovery",
        remotePath: "",
        filename: s.title,
        year: s.year,
        overview: s.overview,
        posterUrl: s.poster ? `https://simkl.in/posters/${s.poster}_m.jpg` : undefined,
        genres: s.genres || [],
        libraryType: "tv",
        addedAt: now - idx * 1000,
        lastScannedAt: now,
      })
    );

    setTraktDiscoveryData({
      trendingMovies,
      trendingShows,
      anticipatedMovies: [],
      anticipatedShows: [],
      lastDiscoveryFetchAt: now,
    });
    setTraktSettings({ discoveryShelvesEnabled: true, enabled: true });

    return true;
  } catch (e) {
    console.error("Error refreshing Simkl discovery:", e);
    return false;
  }
}
