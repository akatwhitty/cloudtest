import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X, Globe, Link2, Sparkles, Film, Tv, Music, BookOpen,
  CheckCircle2, AlertCircle, Loader2, ArrowRight, HardDrive,
  DownloadCloud, Star, Play, ShieldAlert,
} from "lucide-react";
import {
  useAppStore,
  type LibraryType,
  type Library,
  type MediaItem,
} from "../../store/appStore";
import {
  fetchWebStreamInfo,
  matchMetadataForStream,
  type WebStreamInfo,
  type MatchedMetadata,
} from "../../lib/streamResolver";
import { persistItems } from "../../lib/libraryDb";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  defaultLibraryType?: LibraryType;
  defaultLibraryId?: string;
};

export function AddStreamBookmarkModal({
  isOpen,
  onClose,
  defaultLibraryType = "movies",
  defaultLibraryId,
}: Props) {
  const { libraries, addLibrary, upsertMediaItem, tmdbApiKey } = useAppStore();

  const [url, setUrl] = useState("");
  const [isInspecting, setIsInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [streamInfo, setStreamInfo] = useState<WebStreamInfo | null>(null);
  const [matchedMeta, setMatchedMeta] = useState<MatchedMetadata | null>(null);
  const [editableTitle, setEditableTitle] = useState("");
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>("");
  const [libraryType, setLibraryType] = useState<LibraryType>(defaultLibraryType);
  const [ingestMode, setIngestMode] = useState<"bookmark" | "download">("bookmark");

  // Sync library selection
  useEffect(() => {
    if (defaultLibraryId) {
      setSelectedLibraryId(defaultLibraryId);
      const found = libraries.find((l) => l.id === defaultLibraryId);
      if (found) setLibraryType(found.type);
    } else {
      const match = libraries.find((l) => l.type === defaultLibraryType);
      if (match) {
        setSelectedLibraryId(match.id);
        setLibraryType(match.type);
      } else if (libraries.length > 0) {
        setSelectedLibraryId(libraries[0].id);
        setLibraryType(libraries[0].type);
      }
    }
  }, [defaultLibraryId, defaultLibraryType, libraries, isOpen]);

  if (!isOpen) return null;

  const handleInspectUrl = async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setErrorMsg("Please enter or paste a valid web URL or media stream link.");
      return;
    }

    setIsInspecting(true);
    setErrorMsg("");
    setSuccessMsg("");
    setStreamInfo(null);
    setMatchedMeta(null);

    try {
      const info = await fetchWebStreamInfo(trimmed);
      setStreamInfo(info);

      // Auto-switch library type if detected
      let targetType = libraryType;
      if (info.media_type === "tv" || info.media_type === "adult" || info.media_type === "music") {
        targetType = info.media_type as LibraryType;
        setLibraryType(targetType);
        const match = libraries.find((l) => l.type === targetType);
        if (match) setSelectedLibraryId(match.id);
      }

      // Query Cinemeta / TMDB for rich metadata
      const meta = await matchMetadataForStream(
        info.clean_title,
        targetType,
        info.year,
        tmdbApiKey
      );
      setMatchedMeta(meta);
      setEditableTitle(meta.title || info.clean_title);
    } catch (err: any) {
      console.error("Inspect error:", err);
      setErrorMsg(err.message || String(err) || "Failed to inspect URL");
    } finally {
      setIsInspecting(false);
    }
  };

  const handleAddBookmark = async () => {
    if (!streamInfo) return;

    let targetLibId = selectedLibraryId;

    // If no library exists, create a default "Web Streams" library for this type
    if (!targetLibId) {
      const newLib: Library = {
        id: `lib-web-${Date.now()}`,
        name: `Web Streams (${libraryType})`,
        type: libraryType,
        remotePaths: ["web:"],
      };
      addLibrary(newLib);
      targetLibId = newLib.id;
    }

    const title = editableTitle.trim() || streamInfo.clean_title || "Web Stream";
    const itemId = `bm-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const streamLocation = streamInfo.direct_stream_url || streamInfo.original_url;

    const newItem: MediaItem = {
      id: itemId,
      libraryId: targetLibId,
      libraryType,
      remotePath: streamLocation,
      filename: `${title}.${streamInfo.format || "mp4"}`,
      title,
      year: matchedMeta?.year ?? streamInfo.year ?? undefined,
      posterUrl: matchedMeta?.posterUrl || streamInfo.poster_url || undefined,
      backdropUrl: matchedMeta?.backdropUrl || undefined,
      overview: matchedMeta?.overview || streamInfo.description || undefined,
      rating: matchedMeta?.rating ?? undefined,
      genres: matchedMeta?.genres,
      metadataSource: matchedMeta?.metadataSource || "manual",
      metadataId: matchedMeta?.metadataId,
      addedAt: Date.now(),
      lastScannedAt: Date.now(),
      isSourceBookmark: true,
      sourceUrl: streamInfo.original_url,
      sourceProvider: streamInfo.provider,
    };

    try {
      upsertMediaItem(newItem);
      await persistItems([newItem]);
      setSuccessMsg(`Added "${title}" to your ${libraryType} library! (0 MB Storage)`);

      setTimeout(() => {
        onClose();
      }, 1200);
    } catch (err: any) {
      setErrorMsg(`Failed to save stream bookmark: ${err.message || String(err)}`);
    }
  };

  return (
    <div className="fixed inset-0 bg-void/90 backdrop-blur-md flex items-center justify-center z-50 p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        className="bg-panel border border-border rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-surface/30">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center">
              <Globe className="text-accent" size={20} />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-text">Add Web Stream & Source Bookmark</h2>
              <p className="text-xs text-subtle">
                DirectPlay any streaming URL or tube link with 0 MB storage overhead
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-surface flex items-center justify-center text-subtle hover:text-text transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1">
          {/* Error Banner */}
          {errorMsg && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-3.5 rounded-xl bg-red-950/40 border border-red-800/40 flex items-start gap-3"
            >
              <AlertCircle size={18} className="text-red-400 mt-0.5 flex-shrink-0" />
              <div className="text-xs text-red-200 leading-relaxed font-body">
                {errorMsg}
              </div>
            </motion.div>
          )}

          {/* Success Banner */}
          {successMsg && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-3.5 rounded-xl bg-teal-950/40 border border-teal-800/40 flex items-center gap-3 text-teal-200 text-xs font-medium"
            >
              <CheckCircle2 size={18} className="text-teal" />
              <span>{successMsg}</span>
            </motion.div>
          )}

          {/* URL Input Form */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-subtle">
              Source URL or Direct Media Stream
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Link2
                  size={16}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none"
                />
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleInspectUrl();
                  }}
                  placeholder="https://example.com/video.mp4 or streamtape / archive.org link"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-surface border border-border focus:border-accent focus:outline-none text-sm text-text font-mono"
                  disabled={isInspecting}
                />
              </div>
              <button
                onClick={handleInspectUrl}
                disabled={isInspecting || !url.trim()}
                className="btn-accent px-4 py-2.5 text-xs font-medium flex items-center gap-2 disabled:opacity-50 flex-shrink-0"
              >
                {isInspecting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Inspecting…</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={14} />
                    <span>Inspect Stream</span>
                  </>
                )}
              </button>
            </div>
            <p className="text-[11px] text-subtle">
              Supports direct <code className="text-accent/80 font-mono">.mp4</code>, <code className="text-accent/80 font-mono">.mkv</code>, <code className="text-accent/80 font-mono">.m3u8</code> (HLS), Archive.org, Streamtape, and video web pages.
            </p>
          </div>

          {/* Live Stream & Metadata Preview */}
          <AnimatePresence>
            {streamInfo && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="space-y-4 pt-2"
              >
                <div className="p-4 rounded-xl bg-surface/50 border border-border/80 flex gap-4">
                  {/* Poster Thumbnail */}
                  <div className="w-24 h-36 rounded-lg bg-surface flex-shrink-0 overflow-hidden relative border border-border/60">
                    {(matchedMeta?.posterUrl || streamInfo.poster_url) ? (
                      <img
                        src={matchedMeta?.posterUrl || streamInfo.poster_url || ""}
                        alt="Poster preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-subtle gap-1 p-2 text-center">
                        <Film size={24} />
                        <span className="text-[10px]">No Poster</span>
                      </div>
                    )}
                    {/* Provider Tag */}
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 px-1 py-0.5 rounded bg-black/80 text-[9px] font-bold text-accent text-center truncate">
                      {streamInfo.provider}
                    </div>
                  </div>

                  {/* Metadata fields */}
                  <div className="flex-1 space-y-2.5 min-w-0">
                    <div>
                      <label className="block text-[11px] font-medium text-subtle mb-1">
                        Title
                      </label>
                      <input
                        type="text"
                        value={editableTitle}
                        onChange={(e) => setEditableTitle(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-sm text-text font-medium focus:border-accent focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center gap-3 text-xs text-subtle">
                      {(matchedMeta?.year ?? streamInfo.year) && (
                        <span className="font-semibold text-text">
                          {matchedMeta?.year ?? streamInfo.year}
                        </span>
                      )}
                      {matchedMeta?.rating && (
                        <div className="flex items-center gap-1 text-amber-400 font-semibold">
                          <Star size={12} fill="currentColor" />
                          <span>{matchedMeta.rating.toFixed(1)}</span>
                        </div>
                      )}
                      {matchedMeta?.genres && (
                        <span className="truncate">
                          {matchedMeta.genres.slice(0, 3).join(", ")}
                        </span>
                      )}
                      {matchedMeta?.metadataSource === "cinemeta" && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 text-[10px] font-mono">
                          Cinemeta
                        </span>
                      )}
                      {matchedMeta?.metadataSource === "tmdb" && (
                        <span className="px-1.5 py-0.5 rounded bg-teal-500/20 text-teal text-[10px] font-mono">
                          TMDB
                        </span>
                      )}
                    </div>

                    {(matchedMeta?.overview || streamInfo.description) && (
                      <p className="text-xs text-subtle line-clamp-2 leading-relaxed">
                        {matchedMeta?.overview || streamInfo.description}
                      </p>
                    )}

                    <div className="pt-1 flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-accent/15 text-accent text-[10px] font-mono font-bold tracking-wider">
                        0 MB STORAGE
                      </span>
                      <span className="text-[11px] text-subtle font-mono truncate max-w-[280px]">
                        {streamInfo.direct_stream_url || streamInfo.original_url}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Target Library Selector */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-subtle mb-1.5">
                      Target Library
                    </label>
                    <select
                      value={selectedLibraryId}
                      onChange={(e) => {
                        setSelectedLibraryId(e.target.value);
                        const found = libraries.find((l) => l.id === e.target.value);
                        if (found) setLibraryType(found.type);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-surface border border-border text-sm text-text focus:border-accent focus:outline-none"
                    >
                      {libraries.map((lib) => (
                        <option key={lib.id} value={lib.id}>
                          {lib.name} ({lib.type})
                        </option>
                      ))}
                      {libraries.length === 0 && (
                        <option value="">Create new Web Streams library</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-subtle mb-1.5">
                      Media Category
                    </label>
                    <select
                      value={libraryType}
                      onChange={(e) => setLibraryType(e.target.value as LibraryType)}
                      className="w-full px-3 py-2 rounded-xl bg-surface border border-border text-sm text-text focus:border-accent focus:outline-none"
                    >
                      <option value="movies">Movies</option>
                      <option value="tv">TV Series</option>
                      <option value="music">Music</option>
                      <option value="adult">Adult</option>
                      <option value="audiobooks">Audiobooks</option>
                    </select>
                  </div>
                </div>

                {/* Storage Mode Selection */}
                <div className="p-3.5 rounded-xl bg-surface/40 border border-border space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <HardDrive size={15} className="text-accent" />
                      <span className="text-xs font-semibold text-text">Ingestion Mode</span>
                    </div>
                    <span className="text-[11px] text-teal font-medium">
                      {ingestMode === "bookmark" ? "0 MB Overhead" : "Cloud Storage Required"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIngestMode("bookmark")}
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        ingestMode === "bookmark"
                          ? "bg-accent/15 border-accent text-accent"
                          : "bg-surface border-border text-subtle hover:text-text"
                      }`}
                    >
                      <div className="text-xs font-semibold">Source Bookmark</div>
                      <div className="text-[10px] opacity-80 mt-0.5">
                        Stream on demand (0 MB Cloud Storage)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIngestMode("download")}
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        ingestMode === "download"
                          ? "bg-accent/15 border-accent text-accent"
                          : "bg-surface border-border text-subtle hover:text-text"
                      }`}
                    >
                      <div className="text-xs font-semibold">Remote Download</div>
                      <div className="text-[10px] opacity-80 mt-0.5">
                        Transfer file to cloud remote
                      </div>
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-border flex items-center justify-between bg-surface/30">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-medium text-subtle hover:text-text transition-colors"
          >
            Cancel
          </button>

          <button
            onClick={handleAddBookmark}
            disabled={!streamInfo || !!successMsg}
            className="btn-accent px-5 py-2 text-xs font-medium flex items-center gap-2 disabled:opacity-40 shadow-lg shadow-accent/20"
          >
            <Play size={13} fill="currentColor" />
            <span>Add to Library</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </motion.div>
    </div>
  );
}
