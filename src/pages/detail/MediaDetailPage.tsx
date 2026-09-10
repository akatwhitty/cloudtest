import { useState, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, Play, Star, Clock, Calendar, Tag, Wrench, Download, CheckCircle2, HardDrive } from "lucide-react";
import {
  useAppStore,
  isLocalItem,
  getMediaItemDeduplicationKey,
  mergeMediaItems,
  type MediaItem,
} from "../../store/appStore";
import { FixMatchModal } from "../../components/library/FixMatchModal";
import { AUDIO_EXTENSIONS } from "../../lib/mediaTypes";
import { downloadSingleItem } from "../../lib/downloadManager";
import { FavoriteButton } from "../../components/common/FavoriteButton";
import { AddToPlaylistButton } from "../../components/playlist/AddToPlaylistButton";

export function MediaDetailPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { watchProgress, mediaItems } = useAppStore();
  const rawItem = location.state?.item as MediaItem | undefined;
  const [showFixMatch, setShowFixMatch] = useState(false);

  // If a duplicate exists locally, defer to the local version
  const item = useMemo(() => {
    if (!rawItem) return undefined;
    if (isLocalItem(rawItem)) return rawItem;
    const key = getMediaItemDeduplicationKey(rawItem);
    const localMatch = Object.values(mediaItems).find(
      (m) => isLocalItem(m) && getMediaItemDeduplicationKey(m) === key
    );
    return localMatch ? mergeMediaItems(localMatch, rawItem) : rawItem;
  }, [rawItem, mediaItems]);

  if (!item) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-subtle font-body">Item not found.</p>
      </div>
    );
  }

  const progress = useMemo(() => {
    if (!item) return undefined;
    if (watchProgress[item.id]) return watchProgress[item.id];
    if (rawItem && watchProgress[rawItem.id]) return watchProgress[rawItem.id];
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
    const ext = item.filename.split(".").pop()?.toLowerCase() ?? "";

    if (ext === "epub") {
      navigate("/play/epub", { state: { item } });
    } else if (ext === "pdf") {
      navigate("/play/pdf", { state: { item } });
    } else if (AUDIO_EXTENSIONS.includes(ext)) {
      window.dispatchEvent(new CustomEvent("rcloneflix:play-audio", {
        detail: { playlist: [item], playlistIndex: 0 },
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

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Backdrop */}
      <div className="relative h-72 flex-shrink-0">
        {item.backdropUrl || item.showBackdropUrl ? (
          <img
            src={item.backdropUrl ?? item.showBackdropUrl}
            alt={item.title}
            className="w-full h-full object-cover"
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
          {(item.posterUrl ?? item.showPosterUrl) && (
            <img
              src={item.posterUrl ?? item.showPosterUrl}
              alt={item.title}
              className="w-28 rounded-xl border border-border shadow-lg flex-shrink-0"
            />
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
          <motion.button
            onClick={handlePlay}
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            className="btn-primary flex items-center gap-2 px-8 py-3"
          >
            <Play size={18} fill="currentColor" />
            {progress && !progress.completed && pct > 5 ? "Resume" : "Play"}
          </motion.button>

          <FavoriteButton itemId={item.id} size="lg" showLabel />
          <AddToPlaylistButton items={item} size="lg" showLabel />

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

        {/* File info */}
        <div className="bg-panel border border-border rounded-xl p-4">
          <h3 className="text-text font-body font-semibold text-xs uppercase tracking-wider mb-3">File Info</h3>
          <div className="space-y-2">
            <div className="flex gap-3">
              <span className="text-subtle font-body text-xs w-24 flex-shrink-0">Filename</span>
              <span className="text-text font-mono text-xs truncate">{item.filename}</span>
            </div>
            <div className="flex gap-3">
              <span className="text-subtle font-body text-xs w-24 flex-shrink-0">Path</span>
              <span className="text-text font-mono text-xs truncate">{item.remotePath}</span>
            </div>
            {item.metadataSource && (
              <div className="flex gap-3">
                <span className="text-subtle font-body text-xs w-24 flex-shrink-0">Metadata</span>
                <span className="text-text font-body text-xs capitalize">
                  {item.metadataSource} · {item.metadataConfidence ?? "unknown"} confidence
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {showFixMatch && <FixMatchModal item={item} onClose={() => setShowFixMatch(false)} />}
    </div>
  );
}
