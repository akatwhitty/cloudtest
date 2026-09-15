import { memo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Play, MoreVertical, Wrench, CheckCircle2, Clock, Heart, ListPlus, Info, Star, Film, Globe } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAppStore, isItemFavorited, type MediaItem, type WatchProgress } from "../../store/appStore";
import { FixMatchModal } from "./FixMatchModal";
import { AddToPlaylistModal } from "../playlist/AddToPlaylistModal";
import { MediaDetailsModal } from "./MediaDetailsModal";
import { AUDIO_EXTENSIONS } from "../../lib/mediaTypes";
import { useArtwork } from "../../lib/artwork";

type Props = {
  item: MediaItem;
  progress?: WatchProgress;
  onPlay?: (item: MediaItem) => void;
  onFixMatch?: (item: MediaItem) => void;
  index?: number;
};

const PLACEHOLDER_COLORS = [
  "from-violet-900 to-purple-900",
  "from-blue-900 to-indigo-900",
  "from-emerald-900 to-teal-900",
  "from-amber-900 to-orange-900",
  "from-rose-900 to-pink-900",
  "from-cyan-900 to-blue-900",
];

function ProgressBar({ progress }: { progress: WatchProgress }) {
  if (!progress.duration || progress.duration === 0) return null;
  const pct = Math.min(100, Math.round((progress.position / progress.duration) * 100));
  if (pct <= 0) return null;
  return (
    <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/60">
      <div
        className="h-full bg-accent transition-all"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export const MediaCard = memo(function MediaCard({ item, progress, onPlay, onFixMatch, index = 0 }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [showFixMatch, setShowFixMatch] = useState(false);
  const [showPlaylistModal, setShowPlaylistModal] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const isFavorite = useAppStore((s) => isItemFavorited(item, s.favorites, s.mediaItems));
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const colorClass = PLACEHOLDER_COLORS[index % PLACEHOLDER_COLORS.length];
  const isLowConfidence = item.metadataConfidence === "low";
  const navigate = useNavigate();
  const posterSrc = useArtwork(item.posterUrl);

  const ratingScore = item.rating
    ? item.rating > 10
      ? (item.rating / 10).toFixed(1)
      : item.rating.toFixed(1)
    : null;

  // Callers may supply their own handler; otherwise the card owns the modal so
  // the menu entry is never a dead end.
  const openFixMatch = (mediaItem: MediaItem) => {
    if (onFixMatch) onFixMatch(mediaItem);
    else setShowFixMatch(true);
  };

  // Determine play route based on file extension and library type
  const handlePlay = (mediaItem: MediaItem, resume: boolean = true) => {
    if (onPlay) { onPlay(mediaItem); return; }

    const ext = mediaItem.filename.split(".").pop()?.toLowerCase() ?? "";

    if (ext === "epub") {
      navigate("/play/epub", { state: { item: mediaItem } });
    } else if (ext === "pdf") {
      navigate("/play/pdf", { state: { item: mediaItem } });
    } else if (AUDIO_EXTENSIONS.includes(ext)) {
      window.dispatchEvent(new CustomEvent("rcloneflix:play-audio", {
        detail: { playlist: [mediaItem], playlistIndex: 0 },
      }));
    } else {
      navigate("/play/video", {
        state: {
          item: mediaItem,
          resumeAt: resume ? progress?.position : 0,
        },
      });
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: Math.min(index * 0.04, 0.5), duration: 0.35 }}
      className="group relative flex flex-col gap-2"
    >
      {/* Poster */}
      <div
        className="relative rounded-xl overflow-hidden aspect-[2/3] cursor-pointer bg-panel border border-border hover:border-muted transition-all duration-300 hover:shadow-card-hover hover:scale-[1.03]"
        onClick={() => setShowDetails(true)}
      >
        {posterSrc && !imgError ? (
          <img
            src={posterSrc}
            alt={item.title}
            className="w-full h-full object-cover"
            onError={(e) => {
              if (item.posterUrl && e.currentTarget.src !== item.posterUrl) {
                e.currentTarget.src = item.posterUrl;
              } else {
                setImgError(true);
              }
            }}
            loading="lazy"
          />
        ) : (
          <div className={`w-full h-full bg-gradient-to-br ${colorClass} flex items-center justify-center p-3`}>
            <span className="text-white/60 font-display text-center text-sm leading-tight line-clamp-4">
              {item.title}
            </span>
          </div>
        )}

        {/* Hover overlay with Quick Play and Details buttons */}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/45 transition-all duration-300 flex items-center justify-center">
          {/* Quick Play in center */}
          <motion.div
            initial={{ opacity: 0, scale: 0.8 }}
            whileHover={{ opacity: 1, scale: 1.08 }}
            onClick={(e) => {
              e.stopPropagation();
              handlePlay(item);
            }}
            className="w-12 h-12 rounded-full bg-accent/90 hover:bg-accent flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-200 shadow-xl cursor-pointer"
            title="Quick Play"
          >
            <Play size={20} className="text-void ml-1" fill="currentColor" />
          </motion.div>

          {/* Quick Info button at bottom-right on hover */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowDetails(true);
            }}
            className="absolute bottom-3 right-3 px-2 py-1 rounded-lg bg-black/80 hover:bg-black text-white/90 text-xs font-medium flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-sm border border-white/10"
            title="Details & Trailer"
          >
            <Info size={13} className="text-accent" />
            <span>Details</span>
          </button>
        </div>

        {/* Rating badge */}
        {ratingScore && (
          <div className="absolute bottom-2 left-2 z-10 px-1.5 py-0.5 rounded-md bg-black/75 backdrop-blur-sm flex items-center gap-1 text-amber-400 text-[11px] font-semibold border border-amber-500/20">
            <Star size={10} fill="currentColor" />
            <span>{ratingScore}</span>
          </div>
        )}

        {/* Progress bar */}
        {progress && !progress.completed && <ProgressBar progress={progress} />}

        {/* Completed badge */}
        {progress?.completed && (
          <div className="absolute top-2 right-2 w-6 h-6 rounded-full bg-teal flex items-center justify-center">
            <CheckCircle2 size={14} className="text-void" />
          </div>
        )}

        {/* Web Stream Bookmark badge */}
        {item.isSourceBookmark && (
          <div className="absolute top-2 left-2 z-10 px-1.5 py-0.5 rounded-md bg-blue-600/90 backdrop-blur-sm border border-blue-400/30 flex items-center gap-1 text-white text-[10px] font-bold tracking-wider uppercase shadow-md">
            <Globe size={10} className="text-blue-200" />
            <span>STREAM</span>
          </div>
        )}

        {/* Low confidence badge */}
        {isLowConfidence && !isFavorite && !item.isSourceBookmark && (
          <div className="absolute top-2 left-2 bg-black/70 rounded px-1.5 py-0.5">
            <span className="text-yellow-400 text-xs font-body">?</span>
          </div>
        )}

        {/* Favorite indicator badge */}
        {isFavorite && (
          <div className="absolute top-2 left-2 z-10 w-6 h-6 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-rose-500 border border-rose-500/30">
            <Heart size={12} className="fill-rose-500" />
          </div>
        )}

        {/* Context menu button */}
        <button
          onClick={(e) => { e.stopPropagation(); setMenuOpen((s) => !s); }}
          className="absolute top-2 right-2 w-7 h-7 rounded-lg bg-black/60 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/80"
        >
          <MoreVertical size={14} className="text-white" />
        </button>

        {/* Context menu */}
        <AnimatePresence>
          {menuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setMenuOpen(false)}
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: -4 }}
                className="absolute top-10 right-2 z-20 bg-panel border border-border rounded-xl shadow-card-hover overflow-hidden min-w-[180px]"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  onClick={() => { setShowDetails(true); setMenuOpen(false); }}
                  className="flex items-center gap-2.5 w-full px-4 py-2.5 text-text hover:bg-muted text-sm font-body transition-colors"
                >
                  <Info size={14} className="text-accent" />
                  Details & Trailer
                </button>
                <button
                  onClick={() => { handlePlay(item); setMenuOpen(false); }}
                  className="flex items-center gap-2.5 w-full px-4 py-2.5 text-text hover:bg-muted text-sm font-body transition-colors"
                >
                  <Play size={14} />
                  Play
                </button>
                {progress && !progress.completed && (
                  <button
                    onClick={() => { handlePlay(item); setMenuOpen(false); }}
                    className="flex items-center gap-2.5 w-full px-4 py-2.5 text-text hover:bg-muted text-sm font-body transition-colors"
                  >
                    <Clock size={14} />
                    Resume ({formatTime(progress.position)})
                  </button>
                )}
                <div className="border-t border-border" />
                <button
                  onClick={() => {
                    toggleFavorite(item.id);
                    setMenuOpen(false);
                  }}
                  className="flex items-center gap-2.5 w-full px-4 py-2.5 text-text hover:bg-muted text-sm font-body transition-colors"
                >
                  <Heart
                    size={14}
                    className={isFavorite ? "fill-rose-500 text-rose-500" : "text-subtle"}
                  />
                  {isFavorite ? "Remove Favorite" : "Favorite"}
                </button>
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    setShowPlaylistModal(true);
                  }}
                  className="flex items-center gap-2.5 w-full px-4 py-2.5 text-text hover:bg-muted text-sm font-body transition-colors"
                >
                  <ListPlus size={14} className="text-subtle" />
                  Add to Playlist
                </button>
                <div className="border-t border-border" />
                <button
                  onClick={() => { setMenuOpen(false); openFixMatch(item); }}
                  className="flex items-center gap-2.5 w-full px-4 py-2.5 text-subtle hover:text-text hover:bg-muted text-sm font-body transition-colors"
                >
                  <Wrench size={14} />
                  Fix incorrect match
                </button>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>

      <AddToPlaylistModal
        isOpen={showPlaylistModal}
        onClose={() => setShowPlaylistModal(false)}
        items={[item]}
      />

      {/* Details & Trailer Modal */}
      <MediaDetailsModal
        item={item}
        isOpen={showDetails}
        onClose={() => setShowDetails(false)}
        onPlay={(it, res) => handlePlay(it, res)}
        progress={progress}
      />

      {/* Title + meta */}
      <div
        className="px-0.5 cursor-pointer"
        onClick={() => setShowDetails(true)}
      >
        <p className="text-text font-body text-sm font-medium truncate leading-tight hover:text-accent transition-colors">
          {item.title}
        </p>
        <p className="text-subtle font-body text-xs mt-0.5">
          {item.year && <span>{item.year}</span>}
          {item.season && item.episode && (
            <span>
              {item.year ? " · " : ""}S{String(item.season).padStart(2, "0")}E
              {String(item.episode).padStart(2, "0")}
            </span>
          )}
          {item.artist && <span>{item.artist}</span>}
          {item.author && <span>{item.author}</span>}
        </p>
      </div>

      {showFixMatch && (
        <FixMatchModal item={item} onClose={() => setShowFixMatch(false)} />
      )}
    </motion.div>
  );
});

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}
