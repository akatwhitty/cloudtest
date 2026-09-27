import { useState, useMemo, useEffect } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Star, Play, ChevronDown, ChevronUp, Download, Trash2, CheckCircle2 } from "lucide-react";
import { useAppStore, selectTvShows, type TvShow, type TvEpisode } from "../../store/appStore";
import { useToastStore } from "../../store/toastStore";
import { downloadSingleItem, downloadSeason } from "../../lib/downloadManager";
import { FavoriteButton } from "../../components/common/FavoriteButton";
import { AddToPlaylistButton } from "../../components/playlist/AddToPlaylistButton";

export function TvShowPage() {
  const { showId } = useParams<{ showId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { mediaItems, watchProgress } = useAppStore();

  const show = useMemo(() => {
    const locShow = location.state?.show as TvShow | undefined;
    if (locShow && (!showId || locShow.showId === showId)) {
      return locShow;
    }
    if (showId) {
      const shows = selectTvShows(mediaItems);
      const decoded = decodeURIComponent(showId);
      const found = shows.find(
        (s) =>
          s.showId === showId ||
          s.showId === decoded ||
          s.title.toLowerCase() === decoded.toLowerCase()
      );
      if (found) return found;
    }
    return locShow;
  }, [showId, location.state, mediaItems]);

  const seasons = useMemo(() => {
    if (!show) return [];
    return Object.values(show.seasons).sort((a, b) => a.seasonNumber - b.seasonNumber);
  }, [show]);

  const allEpisodes = useMemo(() => {
    if (!show) return [];
    // Sort seasons 1..N first, then Season 0 (specials)
    const sortedSeasons = Object.values(show.seasons).sort((a, b) => {
      if (a.seasonNumber === 0) return 1;
      if (b.seasonNumber === 0) return -1;
      return a.seasonNumber - b.seasonNumber;
    });
    return sortedSeasons.flatMap((s) => s.episodes);
  }, [show]);

  const watchNext = useMemo(() => {
    if (!allEpisodes.length) return null;

    // 1. Look for in-progress episode
    const inProgress = allEpisodes.find((ep) => {
      const p = watchProgress[ep.id];
      return p && !p.completed && p.position > 10 && (p.duration <= 0 || p.position < p.duration - 15);
    });

    if (inProgress) {
      const p = watchProgress[inProgress.id];
      return {
        episode: inProgress,
        isResume: true,
        position: p?.position ?? 0,
        allCompleted: false,
      };
    }

    // 2. Look for first unwatched episode
    const unwatched = allEpisodes.find((ep) => {
      const p = watchProgress[ep.id];
      return !p || !p.completed;
    });

    if (unwatched) {
      return {
        episode: unwatched,
        isResume: false,
        position: 0,
        allCompleted: false,
      };
    }

    // 3. Fallback: all completed
    return {
      episode: allEpisodes[0],
      isResume: false,
      position: 0,
      allCompleted: true,
    };
  }, [allEpisodes, watchProgress]);

  const [expandedSeason, setExpandedSeason] = useState<number | null>(null);

  useEffect(() => {
    if (expandedSeason === null && show) {
      if (watchNext?.episode?.season !== undefined) {
        setExpandedSeason(watchNext.episode.season);
      } else {
        const sortedNums = Object.keys(show.seasons).map(Number).sort((a, b) => a - b);
        setExpandedSeason(sortedNums[0] ?? null);
      }
    }
  }, [show, watchNext, expandedSeason]);

  const [posterError, setPosterError] = useState(false);

  if (!show) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="text-subtle font-body text-base">Show not found.</p>
        <button onClick={() => navigate("/tv")} className="btn-secondary text-xs py-2 px-4">
          Back to TV Shows
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Backdrop hero */}
      <div className="relative h-72 flex-shrink-0">
        {show.backdropUrl ? (
          <img src={show.backdropUrl} alt={show.title} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-panel to-muted" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-void via-void/70 to-transparent" />

        {/* Back button */}
        <button
          onClick={() => navigate(-1)}
          className="absolute top-4 left-6 flex items-center gap-2 text-white/80 hover:text-white transition-colors"
        >
          <ArrowLeft size={20} />
          <span className="font-body text-sm">TV Shows</span>
        </button>

        {/* Show info overlay */}
        <div className="absolute bottom-4 left-6 right-6 flex items-end justify-between gap-4">
          <div className="flex items-end gap-4 min-w-0">
            {show.posterUrl && !posterError ? (
              <img
                src={show.posterUrl}
                alt=""
                className="w-24 rounded-lg border border-border shadow-2xl flex-shrink-0 -mb-8 object-cover aspect-[2/3] bg-panel"
                onError={() => setPosterError(true)}
              />
            ) : null}
            <div className="pb-1 min-w-0">
              <h1 className="font-display text-3xl sm:text-4xl text-white tracking-wide truncate">{show.title.toUpperCase()}</h1>
              <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                {show.year && <span className="text-white/60 font-body text-sm">{show.year}</span>}
                {show.rating && (
                  <span className="flex items-center gap-1 text-white/60 font-body text-sm">
                    <Star size={12} className="text-accent" fill="currentColor" />
                    {show.rating.toFixed(1)}
                  </span>
                )}
                <span className="text-white/60 font-body text-sm">
                  {seasons.length} Season{seasons.length !== 1 ? "s" : ""} · {show.episodeCount} Episodes
                </span>
              </div>
            </div>
          </div>

          {/* Watch Next / Play Next Hero Action Button */}
          {watchNext && (
            <div className="flex items-center gap-2 shrink-0 pb-1">
              <button
                onClick={() =>
                  navigate("/play/video", {
                    state: {
                      item: watchNext.episode,
                      resumeAt: watchNext.isResume ? watchNext.position : 0,
                      seriesEpisodes: allEpisodes,
                    },
                  })
                }
                className="btn-primary flex items-center gap-2.5 px-5 py-3 shadow-xl shadow-accent/25 hover:scale-[1.03] transition-all cursor-pointer"
                title={watchNext.isResume ? "Resume playback" : "Start next episode"}
              >
                <Play size={18} fill="currentColor" />
                <div className="text-left font-body">
                  <div className="font-bold text-sm leading-none">
                    {watchNext.isResume
                      ? `Resume S${String(watchNext.episode.season ?? 1).padStart(2, "0")}E${String(watchNext.episode.episode ?? 1).padStart(2, "0")}`
                      : watchNext.allCompleted
                      ? "Watch Again (S01E01)"
                      : `Watch Next: S${String(watchNext.episode.season ?? 1).padStart(2, "0")}E${String(watchNext.episode.episode ?? 1).padStart(2, "0")}`}
                  </div>
                  {watchNext.episode.episodeTitle && (
                    <div className="text-[11px] text-void/80 truncate max-w-[220px] mt-0.5 leading-none">
                      {watchNext.episode.episodeTitle}
                    </div>
                  )}
                </div>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Overview */}
      <div className={`px-6 ${show.posterUrl ? "pt-10" : "pt-4"} pb-4`}>
        {show.overview && (
          <p className="text-subtle font-body text-sm leading-relaxed max-w-2xl">{show.overview}</p>
        )}
      </div>

      {/* Seasons */}
      <div className="px-6 pb-12 space-y-3">
        {seasons.map((season) => (
          <div key={season.seasonNumber} className="bg-panel border border-border rounded-xl overflow-hidden">
            {/* Season header */}
            <button
              onClick={() => setExpandedSeason(
                expandedSeason === season.seasonNumber ? null : season.seasonNumber
              )}
              className="w-full flex items-center justify-between px-5 py-4 hover:bg-muted transition-colors"
            >
              <div className="flex items-center gap-3">
                <span className="font-body font-semibold text-bright text-sm">
                  {season.seasonNumber === 0 ? "Specials" : `Season ${season.seasonNumber}`}
                </span>
                <span className="text-subtle font-body text-xs">
                  {season.episodes.length} episode{season.episodes.length !== 1 ? "s" : ""}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <AddToPlaylistButton
                  items={season.episodes}
                  size="sm"
                  showLabel
                  label="Add Season"
                />
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    downloadSeason(season.episodes, show.title, season.seasonNumber);
                  }}
                  title={`Download ${season.seasonNumber === 0 ? "Specials" : `Season ${season.seasonNumber}`}`}
                  className="btn-secondary text-xs py-1 px-2.5 flex items-center gap-1.5 hover:text-accent transition-colors"
                >
                  <Download size={12} />
                  Download Season
                </button>
                {expandedSeason === season.seasonNumber
                  ? <ChevronUp size={16} className="text-subtle" />
                  : <ChevronDown size={16} className="text-subtle" />}
              </div>
            </button>

            {/* Episode list */}
            <AnimatePresence>
              {expandedSeason === season.seasonNumber && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden border-t border-border"
                >
                  {season.episodes.map((episode, i) => (
                    <EpisodeRow
                      key={episode.id}
                      episode={episode}
                      index={i}
                      progress={watchProgress[episode.id]}
                      allEpisodes={allEpisodes}
                    />
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        ))}
      </div>
    </div>
  );
}

function EpisodeRow({
  episode,
  index,
  progress,
  allEpisodes,
}: {
  episode: TvEpisode;
  index: number;
  progress?: { position: number; duration: number; completed: boolean };
  allEpisodes?: TvEpisode[];
}) {
  const navigate = useNavigate();
  const removeMediaItem = useAppStore((s) => s.removeMediaItem);
  const addToast = useToastStore((s) => s.addToast);
  const pct = progress && progress.duration ? (progress.position / progress.duration) * 100 : 0;
  const isCompleted = progress?.completed || (progress && progress.duration > 0 && progress.position / progress.duration > 0.9);
  const [thumbError, setThumbError] = useState(false);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: index * 0.03 }}
      className="flex items-start gap-4 px-5 py-4 hover:bg-muted transition-colors cursor-pointer border-b border-border/50 last:border-0 group"
      onClick={() =>
        navigate("/play/video", {
          state: {
            item: episode,
            resumeAt: progress?.position,
            seriesEpisodes: allEpisodes,
          },
        })
      }
    >
      {/* Thumbnail */}
      <div className="relative w-28 h-16 rounded-lg overflow-hidden bg-muted flex-shrink-0">
        {episode.thumbUrl && !thumbError ? (
          <img
            src={episode.thumbUrl}
            alt=""
            className="w-full h-full object-cover"
            onError={() => setThumbError(true)}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-panel to-muted flex items-center justify-center">
            <Play size={20} className="text-subtle" />
          </div>
        )}
        {/* Completed indicator */}
        {isCompleted && (
          <div className="absolute top-1.5 right-1.5 z-10 p-0.5 rounded-full bg-black/70 text-emerald-400 backdrop-blur-sm border border-emerald-500/30">
            <CheckCircle2 size={13} />
          </div>
        )}
        {/* Progress bar */}
        {pct > 0 && !isCompleted && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/60">
            <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
          </div>
        )}
        {/* Play overlay */}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 flex items-center justify-center transition-all">
          <div className="w-8 h-8 rounded-full bg-accent/90 items-center justify-center hidden group-hover:flex">
            <Play size={14} className="text-void ml-0.5" fill="currentColor" />
          </div>
        </div>
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-subtle font-body text-xs font-medium">
            E{String(episode.episode).padStart(2, "0")}
          </span>
          <span className="text-text font-body text-sm font-medium truncate">
            {episode.episodeTitle ?? episode.title}
          </span>
        </div>
        {episode.overview && (
          <p className="text-subtle font-body text-xs line-clamp-2 leading-relaxed">{episode.overview}</p>
        )}
        {progress && !progress.completed && pct > 0 && (
          <p className="text-accent font-body text-xs mt-1">
            Resume · {Math.round(pct)}% watched
          </p>
        )}
      </div>

      {/* Episode actions */}
      <div className="flex items-center gap-1.5 self-center pl-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <FavoriteButton itemId={episode.id} size="sm" />
        <AddToPlaylistButton items={episode} size="sm" />
        <button
          onClick={(e) => {
            e.stopPropagation();
            downloadSingleItem(episode);
          }}
          title={`Download E${episode.episode ?? ""}: ${episode.episodeTitle ?? episode.title}`}
          className="p-2 rounded-lg bg-surface/80 hover:bg-surface text-subtle hover:text-accent transition-colors"
        >
          <Download size={15} />
        </button>
        {episode.isSourceBookmark && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              removeMediaItem(episode.id);
              addToast(`Deleted bookmark "${episode.episodeTitle ?? episode.title}"`, "info");
            }}
            title="Delete Bookmark"
            className="p-2 rounded-lg bg-surface/80 hover:bg-danger/20 text-subtle hover:text-danger transition-colors"
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
    </motion.div>
  );
}
