import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Search, Check, Loader2 } from "lucide-react";
import { useAppStore, type MediaItem } from "../../store/appStore";

type Props = {
  item: MediaItem;
  onClose: () => void;
};

type SearchResult = {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  year?: number;
  duration?: number;
  genres?: string[];
  posterUrl?: string;
  overview?: string;
  source: "cinemeta" | "tmdb" | "musicbrainz" | "openlibrary" | "itunes" | "deezer" | "theporndb";
};

export function FixMatchModal({ item, onClose }: Props) {
  const { tmdbApiKey, thePornDbApiKey, updateItemMetadata } = useAppStore();
  const initialQuery =
    item.libraryType === "music"
      ? item.album
        ? `${item.artist ? item.artist + " " : ""}${item.album}`
        : item.artist
        ? `${item.artist} ${item.title}`
        : item.title
      : item.title;
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const handleSearch = async () => {
    if (!query.trim()) return;
    setLoading(true);
    setResults([]);

    try {
      const found: SearchResult[] = [];

      if (item.libraryType === "movies" || item.libraryType === "tv") {
        const type = item.libraryType === "tv" ? "series" : "movie";
        try {
          const res = await fetch(
            `https://v3-cinemeta.strem.io/catalog/${type}/top/search=${encodeURIComponent(query)}.json`
          );
          if (res.ok) {
            const data = await res.json();
            (data.metas ?? []).slice(0, 8).forEach((m: Record<string, unknown>) => {
              const rawYear = (m.year as string) || (m.releaseInfo as string);
              const y = rawYear ? parseInt(String(rawYear).split("-")[0]) : undefined;
              found.push({
                id: (m.id as string) || "",
                title: (m.name as string) ?? query,
                year: isNaN(y as number) ? undefined : y,
                posterUrl: m.poster as string | undefined,
                overview: m.description as string | undefined,
                source: "cinemeta",
              });
            });
          }
        } catch {}

        if (found.length === 0 && tmdbApiKey) {
          const tmdbType = item.libraryType === "tv" ? "tv" : "movie";
          const res = await fetch(
            `https://api.themoviedb.org/3/search/${tmdbType}?query=${encodeURIComponent(query)}&language=en-US&page=1`,
            { headers: { Authorization: `Bearer ${tmdbApiKey}` } }
          );
          if (res.ok) {
            const data = await res.json();
            (data.results ?? []).slice(0, 8).forEach((r: Record<string, unknown>) => {
              found.push({
                id: String(r.id),
                title: (r.title as string) ?? (r.name as string) ?? query,
                year: r.release_date
                  ? parseInt((r.release_date as string).split("-")[0])
                  : r.first_air_date
                  ? parseInt((r.first_air_date as string).split("-")[0])
                  : undefined,
                posterUrl: r.poster_path
                  ? `https://image.tmdb.org/t/p/w92${r.poster_path}`
                  : undefined,
                overview: r.overview as string,
                source: "tmdb",
              });
            });
          }
        }
      } else if (item.libraryType === "adult") {
        if (thePornDbApiKey) {
          try {
            const res = await fetch(
              `https://api.theporndb.net/scenes?q=${encodeURIComponent(query)}`,
              { headers: { Authorization: `Bearer ${thePornDbApiKey}` } }
            );
            if (res.ok) {
              const data = await res.json();
              (data.data ?? []).slice(0, 8).forEach((scene: any) => {
                const poster =
                  scene.poster ??
                  scene.posters?.large ??
                  scene.posters?.medium ??
                  scene.posters?.small ??
                  scene.posters?.full ??
                  (Array.isArray(scene.posters)
                    ? (typeof scene.posters[0] === "string" ? scene.posters[0] : scene.posters[0]?.url)
                    : undefined);
                const y = scene.date ? parseInt(scene.date.substring(0, 4), 10) : undefined;
                found.push({
                  id: String(scene.id),
                  title: scene.title ?? query,
                  year: isNaN(y as number) ? undefined : y,
                  duration: typeof scene.duration === "number" ? scene.duration : undefined,
                  genres: Array.isArray(scene.tags) ? scene.tags.map((t: any) => t.name).filter(Boolean) : undefined,
                  posterUrl: poster,
                  overview: scene.description,
                  source: "theporndb",
                });
              });
            }
          } catch {}
        }
        if (found.length === 0 && tmdbApiKey) {
          try {
            const res = await fetch(
              `https://api.themoviedb.org/3/search/movie?query=${encodeURIComponent(query)}&language=en-US&page=1`,
              { headers: { Authorization: `Bearer ${tmdbApiKey}` } }
            );
            if (res.ok) {
              const data = await res.json();
              (data.results ?? []).slice(0, 8).forEach((r: Record<string, unknown>) => {
                found.push({
                  id: String(r.id),
                  title: (r.title as string) ?? query,
                  year: r.release_date ? parseInt((r.release_date as string).split("-")[0]) : undefined,
                  posterUrl: r.poster_path ? `https://image.tmdb.org/t/p/w92${r.poster_path}` : undefined,
                  overview: r.overview as string,
                  source: "tmdb",
                });
              });
            }
          } catch {}
        }
      } else if (item.libraryType === "books" || item.libraryType === "audiobooks") {
        const res = await fetch(
          `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=8`
        );
        if (res.ok) {
          const data = await res.json();
          (data.docs ?? []).forEach((r: Record<string, unknown>) => {
            const coverId = r.cover_i as number | undefined;
            found.push({
              id: r.key as string,
              title: r.title as string,
              year: r.first_publish_year as number | undefined,
              posterUrl: coverId
                ? `https://covers.openlibrary.org/b/id/${coverId}-S.jpg`
                : undefined,
              overview: (r.author_name as string[])?.join(", "),
              source: "openlibrary",
            });
          });
        }
      } else if (item.libraryType === "music") {
        // Query iTunes first (fast, comprehensive, includes 600x600 artwork)
        try {
          const itunesRes = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=10`
          );
          if (itunesRes.ok) {
            const data = await itunesRes.json();
            (data.results ?? []).forEach((r: any) => {
              const rawPoster = r.artworkUrl100 as string | undefined;
              const poster = rawPoster ? rawPoster.replace(/\/\d+x\d+bb\./, "/600x600bb.") : undefined;
              const y = r.releaseDate ? parseInt(r.releaseDate.split("-")[0]) : undefined;
              const isCollection = r.wrapperType === "collection";
              found.push({
                id: String(r.trackId || r.collectionId),
                title: isCollection ? r.collectionName : (r.trackName ?? r.collectionName ?? query),
                artist: r.artistName,
                album: r.collectionName,
                year: isNaN(y as number) ? undefined : y,
                duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : undefined,
                genres: r.primaryGenreName ? [r.primaryGenreName] : undefined,
                posterUrl: poster,
                overview: `${r.artistName ?? ""}${r.collectionName ? ` • ${r.collectionName}` : ""}${r.primaryGenreName ? ` (${r.primaryGenreName})` : ""}`,
                source: "itunes",
              });
            });
          }
        } catch {}

        // Deezer fallback if iTunes had no results
        if (found.length === 0) {
          try {
            const deezerRes = await fetch(
              `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=10`
            );
            if (deezerRes.ok) {
              const data = await deezerRes.json();
              (data.data ?? []).forEach((r: any) => {
                found.push({
                  id: String(r.id),
                  title: r.title ?? query,
                  artist: r.artist?.name,
                  album: r.album?.title,
                  duration: r.duration,
                  posterUrl: r.album?.cover_xl || r.album?.cover_big || r.album?.cover_medium,
                  overview: `${r.artist?.name ?? ""}${r.album?.title ? ` • ${r.album.title}` : ""}`,
                  source: "deezer",
                });
              });
            }
          } catch {}
        }

        // MusicBrainz fallback if both returned empty
        if (found.length === 0) {
          try {
            const res = await fetch(
              `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&limit=8&fmt=json`,
              { headers: { "User-Agent": "RcloneFlix/0.5.2 (https://github.com/Ashim3000/rcloneflix)" } }
            );
            if (res.ok) {
              const data = await res.json();
              (data.recordings ?? []).forEach((r: Record<string, unknown>) => {
                const credits = r["artist-credit"] as Array<Record<string, unknown>> | undefined;
                found.push({
                  id: r.id as string,
                  title: r.title as string,
                  year: undefined,
                  overview: credits?.map((c) => c.name).join(", "),
                  source: "musicbrainz",
                });
              });
            }
          } catch {}
        }
      }

      setResults(found);
    } finally {
      setLoading(false);
    }
  };

  const handleSelect = async (result: SearchResult) => {
    setSelected(result.id);
    updateItemMetadata(item.id, {
      title: result.title,
      artist: result.artist ?? item.artist,
      album: result.album ?? item.album,
      duration: result.duration ?? item.duration,
      genres: result.genres ?? item.genres,
      year: result.year ?? item.year,
      posterUrl: result.posterUrl,
      overview: result.overview,
      metadataId: result.id,
      metadataSource: result.source,
      metadataConfidence: "manual",
    });

    // If this item belongs to an album, propagate artwork & artist to sibling tracks
    if (item.libraryType === "music" && item.album && result.posterUrl) {
      const allItems = useAppStore.getState().mediaItems;
      const updates: MediaItem[] = [];
      for (const other of Object.values(allItems)) {
        if (
          other.libraryId === item.libraryId &&
          other.album === item.album &&
          other.id !== item.id
        ) {
          updates.push({
            ...other,
            posterUrl: other.posterUrl || result.posterUrl,
            artist: other.artist || result.artist,
            year: other.year || result.year,
          });
        }
      }
      if (updates.length > 0) {
        useAppStore.getState().bulkUpsertMediaItems(updates);
      }
    }

    setTimeout(onClose, 600);
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 16 }}
        className="bg-surface border border-border rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col shadow-card-hover"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
          <div>
            <h2 className="font-body font-semibold text-bright text-base">Fix Incorrect Match</h2>
            <p className="text-subtle text-xs font-body mt-0.5 truncate max-w-xs">{item.filename}</p>
          </div>
          <button onClick={onClose} className="text-subtle hover:text-text transition-colors p-1">
            <X size={18} />
          </button>
        </div>

        {/* Search */}
        <div className="px-5 py-4 border-b border-border flex-shrink-0">
          <div className="flex gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              placeholder="Search for correct title..."
              className="input-field flex-1"
              autoFocus
            />
            <button
              onClick={handleSearch}
              disabled={loading}
              className="btn-primary px-4 py-3 flex items-center gap-2"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
            </button>
          </div>
        </div>

        {/* Results */}
        <div className="overflow-y-auto flex-1">
          {results.length === 0 && !loading && (
            <div className="flex items-center justify-center py-12 text-subtle font-body text-sm">
              {query !== item.title || results.length === 0
                ? "Search to find the correct match"
                : "No results found"}
            </div>
          )}

          {results.map((result) => (
            <button
              key={result.id}
              onClick={() => handleSelect(result)}
              className="w-full flex items-start gap-3 px-5 py-3 hover:bg-panel transition-colors border-b border-border/50 last:border-0 text-left"
            >
              {/* Poster thumbnail */}
              <div className="w-10 h-14 rounded-lg overflow-hidden bg-muted flex-shrink-0">
                {result.posterUrl ? (
                  <img src={result.posterUrl} alt={result.title} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full bg-muted" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-text font-body font-medium text-sm truncate">{result.title}</p>
                  {selected === result.id && (
                    <Check size={14} className="text-teal flex-shrink-0" />
                  )}
                </div>
                {result.year && (
                  <p className="text-subtle font-body text-xs mt-0.5">{result.year}</p>
                )}
                {result.overview && (
                  <p className="text-subtle font-body text-xs mt-1 line-clamp-2">{result.overview}</p>
                )}
              </div>
            </button>
          ))}
        </div>
      </motion.div>
    </div>
  );
}
