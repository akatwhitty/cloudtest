import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Search, SortAsc, BookOpen } from "lucide-react";
import {
  useAppStore,
  selectItemsByLibrary,
  selectInProgress,
  selectAudiobooks,
  type LibraryType,
  type MediaItem,
} from "../store/appStore";
import { AdultPinLock } from "../components/adult/AdultPinLock";
import { MediaCard } from "../components/library/MediaCard";
import { MediaShelf } from "../components/library/MediaShelf";
import { ScanBar } from "../components/common/ScanBar";
import { scanLibrary } from "../lib/scanner";

type SortKey = "addedAt" | "title" | "year" | "rating";

type Props = {
  libraryType: LibraryType;
};

export function LibraryPage({ libraryType }: Props) {
  const navigate = useNavigate();
  const {
    libraries,
    mediaItems,
    watchProgress,
    adultSettings,
    tmdbApiKey,
    thePornDbApiKey,
  } = useAppStore();

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>("addedAt");

  const matchingLibraries = useMemo(
    () => libraries.filter((l) => l.type === libraryType),
    [libraries, libraryType]
  );

  const isAdult = libraryType === "adult";
  const pinLocked = isAdult && adultSettings.pinEnabled && !adultSettings.unlocked;

  const isBookLibrary = libraryType === "audiobooks" || libraryType === "books";

  const allItems = useMemo(() => {
    if (matchingLibraries.length === 0) return [];

    let items: MediaItem[] = [];
    for (const lib of matchingLibraries) {
      if (isBookLibrary) {
        const groups = selectAudiobooks(mediaItems, lib.id);
        const bookItems = groups.map((g) => {
          const first = g.tracks[0];
          return {
            ...first,
            id: g.id,
            title: g.title,
            author: g.author,
            posterUrl: g.posterUrl || first.posterUrl,
            overview: g.overview || first.overview,
            year: g.year || first.year,
          };
        });
        items.push(...bookItems);
      } else {
        items.push(...selectItemsByLibrary(mediaItems, lib.id));
      }
    }
    return items;
  }, [mediaItems, matchingLibraries, isBookLibrary]);

  const inProgress = useMemo(() => {
    if (matchingLibraries.length === 0) return [];
    const libIds = new Set(matchingLibraries.map((l) => l.id));
    return selectInProgress(mediaItems, watchProgress).filter((i) =>
      libIds.has(i.libraryId)
    );
  }, [mediaItems, watchProgress, matchingLibraries]);

  const filtered = useMemo(() => {
    let items = [...allItems];
    if (search.trim()) {
      const q = search.toLowerCase();
      items = items.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.author?.toLowerCase().includes(q)
      );
    }
    items.sort((a, b) => {
      switch (sort) {
        case "title":
          return a.title.localeCompare(b.title);
        case "year":
          return (b.year ?? 0) - (a.year ?? 0);
        case "rating":
          return (b.rating ?? 0) - (a.rating ?? 0);
        default:
          return b.addedAt - a.addedAt;
      }
    });
    return items;
  }, [allItems, search, sort]);

  const handleItemClick = (item: MediaItem) => {
    navigate("/detail", { state: { item } });
  };

  const handleScanAllTypeLibraries = async () => {
    for (const lib of matchingLibraries) {
      await scanLibrary(lib, {
        tmdb: tmdbApiKey,
        theporndb: thePornDbApiKey,
      });
    }
  };

  if (pinLocked) {
    return <AdultPinLock />;
  }

  const displayName =
    matchingLibraries[0]?.name ??
    libraryType.charAt(0).toUpperCase() + libraryType.slice(1);

  return (
    <div className="flex flex-col h-full">
      <ScanBar libraryId={matchingLibraries[0]?.id} />
      <div className="flex-1 overflow-y-auto">
        {/* Header */}
        <div className="px-8 pt-8 pb-4 flex items-end justify-between">
          <div>
            <h1 className="font-display text-5xl text-bright tracking-wide">
              {displayName.toUpperCase()}
            </h1>
            <p className="text-subtle font-body text-sm mt-1">
              {filtered.length} {filtered.length === 1 ? "item" : "items"}
              {matchingLibraries.length > 0 && (
                <span className="ml-2 font-mono text-xs">
                  · {matchingLibraries.length}{" "}
                  {matchingLibraries.length === 1 ? "library" : "libraries"}
                </span>
              )}
            </p>
          </div>
          {matchingLibraries.length > 0 && (
            <button
              onClick={handleScanAllTypeLibraries}
              className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5"
            >
              Scan Libraries
            </button>
          )}
        </div>

        {/* No library configured */}
        {matchingLibraries.length === 0 && (
          <div className="px-8 py-16 text-center">
            <p className="text-subtle font-body text-sm mb-3">
              No {libraryType} library configured yet.
            </p>
            <button
              onClick={() => navigate("/settings")}
              className="btn-secondary text-sm"
            >
              Add in Settings →
            </button>
          </div>
        )}

        {matchingLibraries.length > 0 && (
          <>
            {/* Continue Watching / Listening */}
            {inProgress.length > 0 && (
              <div className="mb-4">
                <MediaShelf
                  title="Continue Listening / Reading"
                  items={inProgress}
                  progressMap={watchProgress}
                  showProgress
                  onItemClick={handleItemClick}
                />
              </div>
            )}

            {/* Search + Sort */}
            <div className="px-8 mb-5 flex items-center gap-3">
              <div className="relative flex-1 max-w-xs">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search titles or authors..."
                  className="input-field pl-9 py-2 text-sm"
                />
              </div>
              <div className="relative">
                <SortAsc
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle pointer-events-none"
                />
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  className="input-field pl-9 py-2 text-sm appearance-none pr-8"
                >
                  <option value="addedAt">Recently Added</option>
                  <option value="title">Title</option>
                  <option value="year">Year</option>
                  <option value="rating">Rating</option>
                </select>
              </div>
            </div>

            {/* Grid */}
            {filtered.length === 0 ? (
              <div className="px-8 py-12 text-center">
                <p className="text-subtle font-body text-sm">
                  {search ? "No matches found." : "This library is empty."}
                </p>
              </div>
            ) : (
              <div className="px-8 pb-12 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-4">
                {filtered.map((item, idx) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    progress={watchProgress[item.id]}
                    index={idx}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
