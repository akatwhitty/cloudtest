import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useNavigate } from "react-router-dom";
import {
  X, Globe, Link2, Sparkles, Film, Tv, Music, BookOpen,
  CheckCircle2, AlertCircle, Loader2, ArrowRight, HardDrive,
  DownloadCloud, Star, Play, Copy, Check, Search, ExternalLink,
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
  downloadWebStream,
  type WebStreamInfo,
  type MatchedMetadata,
} from "../../lib/streamResolver";
import { persistItems } from "../../lib/libraryDb";
import { useToastStore } from "../../store/toastStore";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  defaultLibraryType?: LibraryType;
  defaultLibraryId?: string;
};

type FixMatchResult = {
  id: string;
  title: string;
  year?: number;
  posterUrl?: string;
  backdropUrl?: string;
  overview?: string;
  rating?: number;
  genres?: string[];
  source: "cinemeta" | "tmdb" | "theporndb";
};

export function AddStreamBookmarkModal({
  isOpen,
  onClose,
  defaultLibraryType = "movies",
  defaultLibraryId,
}: Props) {
  const navigate = useNavigate();
  const { libraries, addLibrary, upsertMediaItem, tmdbApiKey, thePornDbApiKey, rcloneConfigPath } = useAppStore();
  const addToast = useToastStore((s) => s.addToast);

  const [url, setUrl] = useState("");
  const [isInspecting, setIsInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [streamInfo, setStreamInfo] = useState<WebStreamInfo | null>(null);
  const [matchedMeta, setMatchedMeta] = useState<MatchedMetadata | null>(null);
  const [editableTitle, setEditableTitle] = useState("");
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>("");
  const [libraryType, setLibraryType] = useState<LibraryType>(defaultLibraryType);
  const [ingestMode, setIngestMode] = useState<"bookmark" | "download">("bookmark");
  const [downloadTarget, setDownloadTarget] = useState<"local" | "remote">("local");
  const [selectedRemotePath, setSelectedRemotePath] = useState<string>("");

  // Fix Match Drawer state
  const [showFixMatch, setShowFixMatch] = useState(false);
  const [fixMatchQuery, setFixMatchQuery] = useState("");
  const [fixMatchResults, setFixMatchResults] = useState<FixMatchResult[]>([]);
  const [isSearchingFixMatch, setIsSearchingFixMatch] = useState(false);

  // Sync library selection
  useEffect(() => {
    if (defaultLibraryId) {
      setSelectedLibraryId(defaultLibraryId);
      const found = libraries.find((l) => l.id === defaultLibraryId);
      if (found) {
        setLibraryType(found.type);
        if (found.remotePaths?.length) setSelectedRemotePath(found.remotePaths[0]);
      }
    } else {
      const match = libraries.find((l) => l.type === defaultLibraryType);
      if (match) {
        setSelectedLibraryId(match.id);
        setLibraryType(match.type);
        if (match.remotePaths?.length) setSelectedRemotePath(match.remotePaths[0]);
      } else if (libraries.length > 0) {
        setSelectedLibraryId(libraries[0].id);
        setLibraryType(libraries[0].type);
        if (libraries[0].remotePaths?.length) setSelectedRemotePath(libraries[0].remotePaths[0]);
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
    setShowFixMatch(false);

    try {
      const info = await fetchWebStreamInfo(trimmed);
      setStreamInfo(info);

      // Auto-switch library type if detected
      let targetType = libraryType;
      if (info.media_type === "tv" || info.media_type === "adult" || info.media_type === "music") {
        targetType = info.media_type as LibraryType;
        setLibraryType(targetType);
        const match = libraries.find((l) => l.type === targetType);
        if (match) {
          setSelectedLibraryId(match.id);
          if (match.remotePaths?.length) setSelectedRemotePath(match.remotePaths[0]);
        }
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
      setFixMatchQuery(meta.title || info.clean_title);
    } catch (err: any) {
      console.error("Inspect error:", err);
      setErrorMsg(err.message || String(err) || "Failed to inspect URL");
    } finally {
      setIsInspecting(false);
    }
  };

  // Instant Playback without adding to Library
  const handleInstantPlay = () => {
    if (!streamInfo) return;

    const streamLocation = streamInfo.direct_stream_url || streamInfo.original_url;
    const title = editableTitle.trim() || streamInfo.clean_title || "DirectPlay Stream";

    const instantItem: MediaItem = {
      id: `dp-instant-${Date.now()}`,
      libraryId: selectedLibraryId || "directplay",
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

    onClose();
    navigate("/play/video", { state: { item: instantItem } });
  };

  // Fix Match search handler
  const handleSearchFixMatch = async () => {
    if (!fixMatchQuery.trim()) return;
    setIsSearchingFixMatch(true);
    setFixMatchResults([]);

    try {
      const results: FixMatchResult[] = [];
      const q = fixMatchQuery.trim();

      if (libraryType === "movies" || libraryType === "tv") {
        const cType = libraryType === "tv" ? "series" : "movie";
        // 1. Cinemeta
        try {
          const res = await fetch(
            `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(q)}.json`
          );
          if (res.ok) {
            const data = await res.json();
            (data.metas ?? []).slice(0, 8).forEach((m: any) => {
              const rawYear = m.year || m.releaseInfo;
              const y = rawYear ? parseInt(String(rawYear).split("-")[0]) : undefined;
              results.push({
                id: m.id || "",
                title: m.name || q,
                year: isNaN(y as number) ? undefined : y,
                posterUrl: m.poster,
                backdropUrl: m.background,
                overview: m.description,
                rating: typeof m.imdbRating === "number" ? m.imdbRating : parseFloat(m.imdbRating) || undefined,
                genres: Array.isArray(m.genres) ? m.genres : undefined,
                source: "cinemeta",
              });
            });
          }
        } catch {}

        // 2. TMDB if key configured
        if (results.length === 0 && tmdbApiKey) {
          const tmdbType = libraryType === "tv" ? "tv" : "movie";
          const res = await fetch(
            `https://api.themoviedb.org/3/search/${tmdbType}?query=${encodeURIComponent(q)}&language=en-US&page=1`,
            { headers: { Authorization: `Bearer ${tmdbApiKey}` } }
          );
          if (res.ok) {
            const data = await res.json();
            (data.results ?? []).slice(0, 8).forEach((r: any) => {
              const dateStr = r.release_date || r.first_air_date;
              const y = dateStr ? parseInt(dateStr.split("-")[0]) : undefined;
              results.push({
                id: String(r.id),
                title: r.title || r.name || q,
                year: isNaN(y as number) ? undefined : y,
                posterUrl: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : undefined,
                backdropUrl: r.backdrop_path ? `https://image.tmdb.org/t/p/original${r.backdrop_path}` : undefined,
                overview: r.overview,
                rating: typeof r.vote_average === "number" ? r.vote_average : undefined,
                source: "tmdb",
              });
            });
          }
        }
      } else if (libraryType === "adult" && thePornDbApiKey) {
        try {
          const res = await fetch(
            `https://api.theporndb.net/scenes?q=${encodeURIComponent(q)}`,
            { headers: { Authorization: `Bearer ${thePornDbApiKey}` } }
          );
          if (res.ok) {
            const data = await res.json();
            (data.data ?? []).slice(0, 8).forEach((scene: any) => {
              const poster = scene.poster || scene.posters?.large || scene.posters?.medium;
              const y = scene.date ? parseInt(scene.date.substring(0, 4), 10) : undefined;
              results.push({
                id: String(scene.id),
                title: scene.title || q,
                year: isNaN(y as number) ? undefined : y,
                posterUrl: poster,
                overview: scene.description,
                source: "theporndb",
              });
            });
          }
        } catch {}
      }

      setFixMatchResults(results);
    } catch (err) {
      console.warn("Fix match search error:", err);
    } finally {
      setIsSearchingFixMatch(false);
    }
  };

  const handleApplyFixMatch = (res: FixMatchResult) => {
    setMatchedMeta({
      title: res.title,
      year: res.year,
      overview: res.overview,
      posterUrl: res.posterUrl,
      backdropUrl: res.backdropUrl,
      rating: res.rating,
      genres: res.genres,
      metadataSource: res.source === "theporndb" ? "manual" : res.source,
      metadataId: res.id,
    });
    setEditableTitle(res.title);
    setShowFixMatch(false);
  };

  // Add Bookmark or Trigger yt-dlp Download
  const handleSaveAction = async () => {
    if (!streamInfo) return;

    const title = editableTitle.trim() || streamInfo.clean_title || "Web Stream";
    const streamLocation = streamInfo.direct_stream_url || streamInfo.original_url;

    if (ingestMode === "download") {
      // Trigger yt-dlp download & remux to .mp4
      const downloadId = `stream-dl-${Date.now()}`;
      const filename = `${title}.mp4`;

      try {
        await downloadWebStream({
          download_id: downloadId,
          stream_url: streamLocation,
          original_url: streamInfo.original_url,
          filename,
          destination_dir: downloadTarget === "local" ? undefined : undefined,
          remote_upload_path: downloadTarget === "remote" ? selectedRemotePath : undefined,
          config_path: rcloneConfigPath,
        });

        addToast(
          `Started yt-dlp download for "${title}" (${downloadTarget === "local" ? "Local" : "Remote"})`,
          "info",
          5000
        );
        onClose();
      } catch (err: any) {
        setErrorMsg(`Failed starting stream download: ${err.message || String(err)}`);
      }
      return;
    }

    // Bookmark to Library (0 MB)
    let targetLibId = selectedLibraryId;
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

    const itemId = `bm-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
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
      }, 1000);
    } catch (err: any) {
      setErrorMsg(`Failed to save stream bookmark: ${err.message || String(err)}`);
    }
  };

  const handleCopyUrl = () => {
    if (!streamInfo) return;
    const direct = streamInfo.direct_stream_url || streamInfo.original_url;
    navigator.clipboard.writeText(direct);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <div className="fixed inset-0 bg-void/90 backdrop-blur-md flex items-center justify-center z-50 p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        className="bg-panel border border-border rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-surface/30">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center">
              <Globe className="text-accent" size={20} />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-text">DirectPlay & Web Streams</h2>
              <p className="text-xs text-subtle">
                Stream on-demand ad-free, match metadata, or bookmark with 0 MB storage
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
              DirectPlay Stream Link or Web Video URL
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
                  placeholder="https://moviebite.org/watch/..., streamtape, doodstream, or .m3u8/.mp4"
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
                    <span>Resolving…</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={14} />
                    <span>Inspect Stream</span>
                  </>
                )}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-subtle">
              <span>Resolves:</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">MovieBite</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">Streamtape</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">Doodstream</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">Mixdrop</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">Bunkr</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">Archive.org</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">HLS .m3u8</span>
              <span className="px-1.5 py-0.5 rounded bg-surface border border-border/80 font-mono text-[10px]">MP4</span>
            </div>
          </div>

          {/* Live Stream & Metadata Preview */}
          <AnimatePresence>
            {streamInfo && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="space-y-4 pt-1"
              >
                {/* Main Media Card */}
                <div className="p-4 rounded-xl bg-surface/50 border border-border/80 flex gap-4 relative">
                  {/* Poster Thumbnail */}
                  <div className="w-24 h-36 rounded-lg bg-surface flex-shrink-0 overflow-hidden relative border border-border/60 shadow-md">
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
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 px-1 py-0.5 rounded bg-black/85 text-[9px] font-bold text-accent text-center truncate shadow">
                      {streamInfo.provider}
                    </div>
                  </div>

                  {/* Metadata fields */}
                  <div className="flex-1 space-y-2.5 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <label className="block text-[10px] font-semibold uppercase tracking-wider text-subtle mb-1">
                          Media Title
                        </label>
                        <input
                          type="text"
                          value={editableTitle}
                          onChange={(e) => setEditableTitle(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-sm text-text font-medium focus:border-accent focus:outline-none"
                        />
                      </div>

                      {/* Fix Match Trigger */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowFixMatch(!showFixMatch);
                          if (!showFixMatch) handleSearchFixMatch();
                        }}
                        className="mt-5 px-3 py-1.5 rounded-lg bg-accent/15 border border-accent/30 text-accent text-xs font-medium flex items-center gap-1.5 hover:bg-accent/25 transition-all flex-shrink-0"
                        title="Search Cinemeta/TMDB to fix metadata and artwork"
                      >
                        <Sparkles size={13} />
                        <span>Fix Match</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-3 text-xs text-subtle flex-wrap">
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
                        <span className="truncate max-w-[200px]">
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

                    {/* Direct stream URL info and Copy action */}
                    <div className="pt-1 flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-accent/15 text-accent text-[10px] font-mono font-bold tracking-wider">
                        {streamInfo.format?.toUpperCase() || "STREAM"}
                      </span>
                      <span className="text-[11px] text-subtle font-mono truncate max-w-[260px]">
                        {streamInfo.direct_stream_url || streamInfo.original_url}
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyUrl}
                        className="text-subtle hover:text-accent transition-colors ml-auto p-1 rounded hover:bg-surface flex items-center gap-1 text-[11px]"
                        title="Copy direct stream URL"
                      >
                        {copiedUrl ? <Check size={13} className="text-teal" /> : <Copy size={13} />}
                        <span>{copiedUrl ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Fix Match Search Panel (Expandable) */}
                <AnimatePresence>
                  {showFixMatch && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="p-4 rounded-xl bg-panel border border-accent/30 space-y-3 shadow-inner"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Search size={14} className="text-accent" />
                          <span className="text-xs font-semibold text-text">Fix Match / Search Cinemeta & TMDB</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowFixMatch(false)}
                          className="text-subtle hover:text-text text-xs"
                        >
                          Close
                        </button>
                      </div>

                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={fixMatchQuery}
                          onChange={(e) => setFixMatchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSearchFixMatch();
                          }}
                          placeholder="Search title, e.g. Inception, Breaking Bad..."
                          className="flex-1 px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-text focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleSearchFixMatch}
                          disabled={isSearchingFixMatch}
                          className="btn-accent px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isSearchingFixMatch ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
                          <span>Search</span>
                        </button>
                      </div>

                      {/* Results List */}
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                        {fixMatchResults.map((res) => (
                          <div
                            key={`${res.source}-${res.id}`}
                            onClick={() => handleApplyFixMatch(res)}
                            className="p-2 rounded-lg bg-surface/60 hover:bg-surface border border-border/60 hover:border-accent/50 cursor-pointer transition-all flex items-center gap-3 group"
                          >
                            <div className="w-9 h-12 rounded bg-panel overflow-hidden flex-shrink-0">
                              {res.posterUrl ? (
                                <img src={res.posterUrl} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-subtle">
                                  <Film size={14} />
                                </div>
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-text group-hover:text-accent truncate">
                                  {res.title}
                                </span>
                                {res.year && (
                                  <span className="text-[11px] text-subtle font-medium">({res.year})</span>
                                )}
                                <span className="px-1.5 py-0.2 rounded bg-black/40 text-[9px] font-mono uppercase text-subtle ml-auto">
                                  {res.source}
                                </span>
                              </div>
                              {res.overview && (
                                <p className="text-[11px] text-subtle line-clamp-1 mt-0.5">
                                  {res.overview}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                        {fixMatchResults.length === 0 && !isSearchingFixMatch && (
                          <div className="text-center py-3 text-xs text-subtle">
                            No matches found. Try searching with a different title.
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Ingestion & Storage Options */}
                <div className="p-3.5 rounded-xl bg-surface/40 border border-border space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <HardDrive size={15} className="text-accent" />
                      <span className="text-xs font-semibold text-text">Ingestion Action</span>
                    </div>
                    <span className="text-[11px] text-teal font-medium">
                      {ingestMode === "bookmark" ? "0 MB Storage Overhead" : "yt-dlp Rebuilds .mp4"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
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
                        Stream on demand (0 MB Storage)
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
                      <div className="text-xs font-semibold">Download (.mp4)</div>
                      <div className="text-[10px] opacity-80 mt-0.5">
                        Stitch & save video via yt-dlp
                      </div>
                    </button>
                  </div>

                  {/* Bookmark library selection */}
                  {ingestMode === "bookmark" && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-medium text-subtle mb-1">
                          Target Library
                        </label>
                        <select
                          value={selectedLibraryId}
                          onChange={(e) => {
                            setSelectedLibraryId(e.target.value);
                            const found = libraries.find((l) => l.id === e.target.value);
                            if (found) setLibraryType(found.type);
                          }}
                          className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-text focus:border-accent focus:outline-none"
                        >
                          {libraries.map((lib) => (
                            <option key={lib.id} value={lib.id}>
                              {lib.name} ({lib.type})
                            </option>
                          ))}
                          {libraries.length === 0 && (
                            <option value="">Create Web Streams library</option>
                          )}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-subtle mb-1">
                          Media Category
                        </label>
                        <select
                          value={libraryType}
                          onChange={(e) => setLibraryType(e.target.value as LibraryType)}
                          className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-text focus:border-accent focus:outline-none"
                        >
                          <option value="movies">Movies</option>
                          <option value="tv">TV Series</option>
                          <option value="music">Music</option>
                          <option value="adult">Adult</option>
                          <option value="audiobooks">Audiobooks</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {/* Download destination selection */}
                  {ingestMode === "download" && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-3 text-xs">
                        <label className="flex items-center gap-1.5 cursor-pointer text-text">
                          <input
                            type="radio"
                            name="dlTarget"
                            checked={downloadTarget === "local"}
                            onChange={() => setDownloadTarget("local")}
                            className="accent-accent"
                          />
                          <span>Save Locally (Downloads/RcloneFlix)</span>
                        </label>

                        <label className="flex items-center gap-1.5 cursor-pointer text-text">
                          <input
                            type="radio"
                            name="dlTarget"
                            checked={downloadTarget === "remote"}
                            onChange={() => setDownloadTarget("remote")}
                            className="accent-accent"
                          />
                          <span>Upload to Remote Cloud</span>
                        </label>
                      </div>

                      {downloadTarget === "remote" && (
                        <div>
                          <label className="block text-[11px] font-medium text-subtle mb-1">
                            Destination Remote Directory
                          </label>
                          <input
                            type="text"
                            value={selectedRemotePath}
                            onChange={(e) => setSelectedRemotePath(e.target.value)}
                            placeholder="e.g. gdrive:Movies or onedrive:Videos"
                            className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-text font-mono focus:border-accent focus:outline-none"
                          />
                        </div>
                      )}
                    </div>
                  )}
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

          <div className="flex items-center gap-2.5">
            {/* Play Now (Instant stream without saving) */}
            {streamInfo && (
              <button
                type="button"
                onClick={handleInstantPlay}
                className="px-4 py-2 rounded-xl bg-teal/15 hover:bg-teal/25 border border-teal/40 text-teal text-xs font-semibold flex items-center gap-2 transition-all shadow-md"
                title="Play stream immediately without saving to library"
              >
                <Play size={14} fill="currentColor" />
                <span>Play Now</span>
              </button>
            )}

            {/* Save / Ingest action */}
            <button
              onClick={handleSaveAction}
              disabled={!streamInfo || !!successMsg}
              className="btn-accent px-5 py-2 text-xs font-medium flex items-center gap-2 disabled:opacity-40 shadow-lg shadow-accent/20"
            >
              {ingestMode === "bookmark" ? (
                <>
                  <HardDrive size={14} />
                  <span>Bookmark (0 MB)</span>
                </>
              ) : (
                <>
                  <DownloadCloud size={14} />
                  <span>Start Download (.mp4)</span>
                </>
              )}
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
