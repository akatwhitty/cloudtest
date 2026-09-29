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

  const hasShelves =
    (traktSettings?.trendingMovies && traktSettings.trendingMovies.length > 0) ||
    (traktSettings?.trendingShows && traktSettings.trendingShows.length > 0);

  const now = Date.now();
  if (
    !force &&
    hasShelves &&
    traktSettings?.lastDiscoveryFetchAt &&
    now - traktSettings.lastDiscoveryFetchAt < FORTY_EIGHT_HOURS_MS
  ) {
    return true;
  }

  const headers = getSimklHeaders(clientId, traktSettings?.accessToken);

  try {
    const [moviesRes, showsRes] = await Promise.all([
      fetch(`${SIMKL_API_BASE}/movies/trending?client_id=${encodeURIComponent(clientId)}`, { headers }),
      fetch(`${SIMKL_API_BASE}/tv/trending?client_id=${encodeURIComponent(clientId)}`, { headers }),
    ]);

    let moviesJson: any[] = [];
    let showsJson: any[] = [];

    if (moviesRes.ok) {
      try {
        moviesJson = await moviesRes.json();
      } catch (err) {
        console.warn("Error parsing Simkl movies json:", err);
      }
    } else {
      console.warn("Simkl movies endpoint returned status:", moviesRes.status);
    }

    if (showsRes.ok) {
      try {
        showsJson = await showsRes.json();
      } catch (err) {
        console.warn("Error parsing Simkl shows json:", err);
      }
    } else {
      console.warn("Simkl shows endpoint returned status:", showsRes.status);
    }

    const currentMovies = traktSettings?.trendingMovies || [];
    const currentShows = traktSettings?.trendingShows || [];

    const trendingMovies: MediaItem[] =
      Array.isArray(moviesJson) && moviesJson.length > 0
        ? moviesJson.map((m: any, idx: number) => {
            const simklId = m.ids?.simkl_id || m.ids?.simkl || m.ids?.tmdb || idx;
            const year =
              m.year ||
              (m.release_date
                ? parseInt(m.release_date.split("/").pop() || "0", 10) || undefined
                : undefined);
            return {
              id: `simkl-mv-${simklId}`,
              title: m.title || "Untitled",
              libraryId: "discovery",
              remotePath: "",
              filename: m.title || "Untitled",
              year,
              overview: m.overview || "",
              posterUrl: m.poster ? `https://simkl.in/posters/${m.poster}_m.jpg` : undefined,
              backdropUrl: m.fanart ? `https://simkl.in/fanart/${m.fanart}_medium.jpg` : undefined,
              rating: m.ratings?.imdb?.rating || m.ratings?.simkl?.rating,
              genres: m.genres || [],
              libraryType: "movies",
              addedAt: now - idx * 1000,
              lastScannedAt: now,
            };
          })
        : currentMovies;

    const trendingShows: MediaItem[] =
      Array.isArray(showsJson) && showsJson.length > 0
        ? showsJson.map((s: any, idx: number) => {
            const simklId = s.ids?.simkl_id || s.ids?.simkl || s.ids?.tmdb || idx;
            const year =
              s.year ||
              (s.release_date
                ? parseInt(s.release_date.split("/").pop() || "0", 10) || undefined
                : undefined);
            return {
              id: `simkl-tv-${simklId}`,
              title: s.title || "Untitled",
              libraryId: "discovery",
              remotePath: "",
              filename: s.title || "Untitled",
              year,
              overview: s.overview || "",
              posterUrl: s.poster ? `https://simkl.in/posters/${s.poster}_m.jpg` : undefined,
              backdropUrl: s.fanart ? `https://simkl.in/fanart/${s.fanart}_medium.jpg` : undefined,
              rating: s.ratings?.imdb?.rating || s.ratings?.simkl?.rating,
              genres: s.genres || [],
              libraryType: "tv",
              addedAt: now - idx * 1000,
              lastScannedAt: now,
            };
          })
        : currentShows;

    if (trendingMovies.length === 0 && trendingShows.length === 0) {
      return false;
    }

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
