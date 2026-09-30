import { useState, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, Play, Star, Clock, Calendar, Tag, Wrench, Download, CheckCircle2, HardDrive, Film, Tv, Compass, Copy, Check, Info, Globe } from "lucide-react";
import {
  useAppStore,
  isLocalItem,
  getMediaItemDeduplicationKey,
  mergeMediaItems,
  findAlbumAndTracksForTrack,
  type MediaItem,
} from "../../store/appStore";
import { useToastStore } from "../../store/toastStore";
import { FixMatchModal } from "../../components/library/FixMatchModal";
import { EasynewsSearchModal } from "../../components/discovery/EasynewsSearchModal";
import { AUDIO_EXTENSIONS } from "../../lib/mediaTypes";
import { downloadSingleItem } from "../../lib/downloadManager";
import { FavoriteButton } from "../../components/common/FavoriteButton";
import { AddToPlaylistButton } from "../../components/playlist/AddToPlaylistButton";
import { useArtwork } from "../../lib/artwork";
import { extractMediaTechnicalSpecs } from "../../lib/mediaInfo";

export function MediaDetailPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { mediaItems, watchProgress } = useAppStore();

  const rawItem = (location.state?.item ?? {}) as MediaItem;

  // Find the canonical/merged version of this item from store
  const item = useMemo(() => {
    if (rawItem.matchedLibraryId && mediaItems[rawItem.matchedLibraryId]) {
      return mediaItems[rawItem.matchedLibraryId];
    }
    if (!rawItem.id) return rawItem;
    const direct = mediaItems[rawItem.id];
    if (direct) return direct;

    const key = getMediaItemDeduplicationKey(rawItem);
    const matches = Object.values(mediaItems).filter(
      (m) => getMediaItemDeduplicationKey(m) === key
    );
    if (matches.length > 0) {
      const local = matches.find(isLocalItem);
      return local ? mergeMediaItems(local, rawItem) : matches[0];
    }
    return rawItem;
  }, [rawItem, mediaItems]);

  const [showFixMatch, setShowFixMatch] = useState(false);
  const [showEasynewsSearch, setShowEasynewsSearch] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const tech = useMemo(() => extractMediaTechnicalSpecs(item), [item]);
  const isDownloaded = isLocalItem(item);

  // Derive progress: check direct ID first, then fallback to deduplication key
  const progress = useMemo(() => {
    if (!item.id) return undefined;
    if (watchProgress[item.id]) return watchProgress[item.id];
    if (rawItem.id && watchProgress[rawItem.id]) return watchProgress[rawItem.id];

    const key = getMediaItemDeduplicationKey(item);
    for (const p of Object.values(watchProgress)) {
      const it = mediaItems[p.itemId];
      if (it && getMediaItemDeduplicationKey(it) === key) {
        return p;
      }
    }
    return undefined;
  }, [item, rawItem, watchProgress, mediaItems]);

  const pct = progress?.duration ? (progress.position / progress.duration) * 100 : 0;

  const handlePlay = () => {
    if (!item.remotePath && item.libraryId === "discovery") {
      useToastStore
        .getState()
        .addToast("This title is a discovery recommendation not found in your mapped cloud libraries.", "info");
      return;
    }

    const ext = item.filename.split(".").pop()?.toLowerCase() ?? "";

    if (ext === "epub") {
      navigate("/play/epub", { state: { item } });
    } else if (ext === "pdf") {
      navigate("/play/pdf", { state: { item } });
    } else if (AUDIO_EXTENSIONS.includes(ext) || item.libraryType === "music") {
      const albumInfo = findAlbumAndTracksForTrack(mediaItems, item);
      const playlist = albumInfo?.tracks && albumInfo.tracks.length > 0 ? albumInfo.tracks : [item];
      const playlistIndex = albumInfo ? albumInfo.trackIndex : 0;
      window.dispatchEvent(new CustomEvent("rcloneflix:play-audio", {
        detail: { playlist, playlistIndex },
      }));
      navigate(-1);
    } else {
      navigate("/play/video", { state: { item, resumeAt: progress?.position } });
    }
  };

  const formatDuration = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const initialBackdrop = item.backdropUrl || item.showBackdropUrl;
  const [backdropCandidate, setBackdropCandidate] = useState<string | undefined>(initialBackdrop);
  const [backdropError, setBackdropError] = useState(false);
  const backdropSrc = useArtwork(backdropCandidate);

  // TV episodes should prioritize showPosterUrl for their portrait poster over 16:9 thumbnails
  const initialPoster = item.showPosterUrl || item.posterUrl;
  const [posterCandidate, setPosterCandidate] = useState<string | undefined>(initialPoster);
  const [posterError, setPosterError] = useState(false);
  const posterSrc = useArtwork(posterCandidate);

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Backdrop */}
      <div className="relative h-72 flex-shrink-0 bg-void">
        {backdropSrc && !backdropError ? (
          <img
            src={backdropSrc}
            alt=""
            className="w-full h-full object-cover"
            onError={() => {
              if (item.showBackdropUrl && backdropCandidate !== item.showBackdropUrl) {
                setBackdropCandidate(item.showBackdropUrl);
              } else if (item.backdropUrl && backdropCandidate !== item.backdropUrl) {
                setBackdropCandidate(item.backdropUrl);
              } else {
                setBackdropError(true);
              }
            }}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-panel to-muted" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-void via-void/50 to-void/20" />

        <button
          onClick={() => navigate(-1)}
          className="absolute top-4 left-6 flex items-center gap-2 text-white/80 hover:text-white transition-colors"
        >
          <ArrowLeft size={20} />
          <span className="font-body text-sm">Back</span>
        </button>
      </div>

      {/* Content */}
      <div className="px-8 pb-12 -mt-12 relative">
        <div className="flex gap-6 items-end mb-6">
          {/* Poster */}
          {posterSrc && !posterError ? (
            <img
              src={posterSrc}
              alt=""
              className="w-28 aspect-[2/3] rounded-xl border border-border shadow-lg flex-shrink-0 object-cover bg-panel"
              onError={() => {
                if (item.showPosterUrl && posterCandidate !== item.showPosterUrl) {
                  setPosterCandidate(item.showPosterUrl);
                } else if (item.posterUrl && posterCandidate !== item.posterUrl) {
                  setPosterCandidate(item.posterUrl);
                } else {
                  setPosterError(true);
                }
              }}
            />
          ) : (
            <div className="w-28 aspect-[2/3] rounded-xl border border-border shadow-lg flex-shrink-0 bg-panel flex flex-col items-center justify-center p-3 text-center">
              {item.libraryType === "tv" || item.season !== undefined ? (
                <Tv size={26} className="text-subtle/50 mb-1" />
              ) : (
                <Film size={26} className="text-subtle/50 mb-1" />
              )}
              <span className="text-[11px] text-subtle font-display leading-tight line-clamp-3">
                {item.showTitle || item.title}
              </span>
            </div>
          )}

          <div className="pb-2 min-w-0">
            {item.showTitle && (
              <p className="text-subtle font-body text-sm mb-1">{item.showTitle}</p>
            )}
            <h1 className="font-display text-4xl text-bright tracking-wide leading-tight">
              {item.title.toUpperCase()}
            </h1>
            {item.season && item.episode && (
              <p className="text-accent font-body text-sm mt-1">
                Season {item.season} · Episode {item.episode}
                {item.episodeTitle && ` · ${item.episodeTitle}`}
              </p>
            )}
          </div>
        </div>

        {/* Meta row */}
        <div className="flex flex-wrap items-center gap-4 mb-6 text-subtle font-body text-sm">
          {item.libraryId === "discovery" && !item.remotePath && (
            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-accent/20 text-accent border border-accent/30 flex items-center gap-1">
              <Compass size={11} />
              Discovery Title
            </span>
          )}
          {isLocalItem(item) && (
            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
              <HardDrive size={11} />
              Local File
            </span>
          )}
          {item.year && (
            <span className="flex items-center gap-1.5">
              <Calendar size={13} />
              {item.year}
            </span>
          )}
          {item.rating && (
            <span className="flex items-center gap-1.5">
              <Star size={13} className="text-accent" />
              {item.rating.toFixed(1)}
            </span>
          )}
          {item.duration && (
            <span className="flex items-center gap-1.5">
              <Clock size={13} />
              {formatDuration(item.duration)}
            </span>
          )}
          {item.genres?.map((g) => (
            <span key={g} className="flex items-center gap-1.5">
              <Tag size={13} />
              {g}
            </span>
          ))}
          {item.artist && <span>{item.artist}</span>}
          {item.author && <span>by {item.author}</span>}
        </div>

        {/* Progress bar */}
        {pct > 0 && !progress?.completed && (
          <div className="mb-6">
            <div className="h-1 bg-muted rounded-full overflow-hidden mb-1">
              <div className="h-full bg-accent rounded-full" style={{ width: `${pct}%` }} />
            </div>
            <p className="text-subtle font-body text-xs">{Math.round(pct)}% watched</p>
          </div>
        )}

        {/* Action buttons */}
        <div className="flex flex-wrap items-center gap-3 mb-8">
          {item.remotePath ? (
            <motion.button
              onClick={handlePlay}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="btn-primary flex items-center gap-2 px-8 py-3"
            >
              <Play size={18} fill="currentColor" />
              {progress && !progress.completed && pct > 5
                ? (item.libraryType === "books" ? "Resume Reading" : "Resume")
                : (item.libraryType === "books" ? "Read Now" : "Play")}
            </motion.button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setShowEasynewsSearch(true)}
                className="btn-accent flex items-center gap-2 px-6 py-3"
                title={`Search Usenet for "${item.title}"`}
              >
                <Globe size={18} />
                Search on Easynews
              </button>
              <button
                onClick={() => navigate("/explorer")}
                className="btn-secondary flex items-center gap-2 px-5 py-3"
                title="Search your cloud remotes in Cloud Explorer"
              >
                <Compass size={18} />
                Find in Cloud Explorer
              </button>
            </div>
          )}

          <FavoriteButton itemId={item.id} size="lg" showLabel />
          <AddToPlaylistButton items={item} size="lg" showLabel />

          {item.remotePath && (
            <>
              {isLocalItem(item) ? (
                <div
                  className="btn-secondary opacity-75 cursor-default flex items-center gap-2 px-4 py-3 text-emerald-400"
                  title="This title is stored locally on your device"
                >
                  <CheckCircle2 size={16} />
                  Stored Locally
                </div>
              ) : (
                <button
                  onClick={() => downloadSingleItem(item)}
                  className="btn-secondary flex items-center gap-2 px-4 py-3"
                  title={`Download "${item.title}"`}
                >
                  <Download size={16} />
                  Download
                </button>
              )}

              <button
                onClick={() => setShowFixMatch(true)}
                className="btn-secondary flex items-center gap-2 px-4 py-3"
              >
                <Wrench size={16} />
                Fix Match
              </button>

              {(item.libraryType === "tv" || item.showTitle || item.showId) && (
                <button
                  onClick={() => {
                    const targetId = item.showId || item.showTitle || item.title;
                    navigate(`/tv/show/${encodeURIComponent(targetId)}`);
                  }}
                  className="btn-secondary flex items-center gap-2 px-4 py-3 text-accent border-accent/30 hover:border-accent"
                  title="View full series episode list and seasons"
                >
                  <Tv size={16} />
                  <span>Series Episodes</span>
                </button>
              )}

              <button
                onClick={() => setShowEasynewsSearch(true)}
                className="btn-secondary flex items-center gap-2 px-4 py-3 text-subtle hover:text-white"
                title="Search Easynews Usenet for alternative releases or extras"
              >
                <Globe size={16} />
                Search Easynews
              </button>
            </>
          )}
        </div>

        {/* Overview */}
        {(item.overview ?? item.showOverview) && (
          <div className="mb-6">
            <h3 className="text-text font-body font-semibold text-sm mb-2">Overview</h3>
            <p className="text-subtle font-body text-sm leading-relaxed max-w-2xl">
              {item.overview ?? item.showOverview}
            </p>
          </div>
        )}

        {/* File & Technical Media Info */}
        {item.remotePath ? (
          <div className="bg-panel border border-border rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Info size={14} className="text-accent" />
                <h3 className="text-text font-body font-semibold text-xs uppercase tracking-wider">Media & File Specs</h3>
              </div>
              {tech.container && (
                <span className="px-2 py-0.5 rounded bg-surface border border-border text-[10px] font-mono uppercase text-accent font-semibold">
                  {tech.container}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
              {tech.resolution && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">Resolution</span>
                  <span className="text-accent font-mono font-semibold text-xs">{tech.resolution}</span>
                </div>
              )}
              {tech.videoCodec && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">Video Codec</span>
                  <span className="text-text font-mono text-xs font-medium">{tech.videoCodec}</span>
                </div>
              )}
              {tech.audioCodec && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">Audio Codec</span>
                  <span className="text-text font-mono text-xs font-medium">{tech.audioCodec}</span>
                </div>
              )}
              {tech.sizeFormatted && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">File Size</span>
                  <span className="text-text font-mono text-xs font-medium">{tech.sizeFormatted}</span>
                </div>
              )}
              {tech.durationFormatted && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">Duration</span>
                  <span className="text-text font-mono text-xs font-medium">{tech.durationFormatted}</span>
                </div>
              )}
              {item.metadataSource && (
                <div className="p-2.5 rounded-lg bg-surface/60 border border-border/40">
                  <span className="text-subtle/70 block text-[10px] uppercase font-mono">Metadata Match</span>
                  <span className="text-text uppercase font-mono text-[10px] font-semibold">
                    {item.metadataSource} ({item.metadataConfidence ?? "auto"})
                  </span>
                </div>
              )}
            </div>

            {/* Remote File Path with 1-click Copy */}
            {tech.fullPath && (
              <div className="pt-2.5 border-t border-border/40 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <span className="text-subtle/70 text-[10px] uppercase font-mono block">Full Remote Path</span>
                  <p className="text-text font-mono text-xs truncate" title={tech.fullPath}>
                    {tech.fullPath}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(tech.fullPath);
                    setCopiedPath(true);
                    useToastStore.getState().addToast("Copied file path to clipboard", "success");
                    setTimeout(() => setCopiedPath(false), 2000);
                  }}
                  className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5 shrink-0"
                  title="Copy full remote path"
                >
                  {copiedPath ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  <span>{copiedPath ? "Copied" : "Copy Path"}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-panel border border-border rounded-xl p-4">
            <h3 className="text-text font-body font-semibold text-xs uppercase tracking-wider mb-2">Discovery Catalog Recommendation</h3>
            <p className="text-subtle font-body text-xs leading-relaxed">
              This title is featured in trending global discovery. If you have this file on another cloud remote or folder, map it in Settings &rarr; Libraries or search your remotes in Cloud Explorer.
            </p>
          </div>
        )}
      </div>

      {showFixMatch && <FixMatchModal item={item} onClose={() => setShowFixMatch(false)} />}

      <EasynewsSearchModal
        isOpen={showEasynewsSearch}
        onClose={() => setShowEasynewsSearch(false)}
        initialQuery={item.title || item.showTitle || ""}
      />
    </div>
  );
}
