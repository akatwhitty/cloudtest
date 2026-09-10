import { useEffect, useRef, useState, useCallback } from "react";
import { motion } from "framer-motion";
import {
  Play, Pause, SkipBack, SkipForward, Volume2, VolumeX,
  ChevronDown, Disc, Loader2, Download,
} from "lucide-react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { useAppStore, type MediaItem } from "../../store/appStore";
import { useArtwork } from "../../lib/artwork";
import { downloadSingleItem, getDownloadedFilePath } from "../../lib/downloadManager";
import { FavoriteButton } from "../common/FavoriteButton";
import { AddToPlaylistButton } from "../playlist/AddToPlaylistButton";

type Props = {
  playlist: MediaItem[];
  playlistIndex: number;
  onClose: () => void;
};

export function AudioMiniPlayer({ playlist, playlistIndex: initialIndex, onClose }: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const prefetchAudioRef = useRef<HTMLAudioElement | null>(null);
  const prefetchTrackIdRef = useRef<string | null>(null);
  const prefetchUrlRef = useRef<string | null>(null);
  const { rcloneConfigPath, libraries, updateWatchProgress, watchProgress } = useAppStore();

  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLocal, setIsLocal] = useState(false);

  const currentTrack = playlist[currentIndex] ?? null;
  const posterSrc = useArtwork(currentTrack?.posterUrl);

  // Stream URL fetcher: checks local download first (< 0.2ms), then falls back to rclone HTTP daemon
  const getStreamUrlForTrack = useCallback(
    async (track: MediaItem): Promise<string> => {
      const localPath = await getDownloadedFilePath(track);
      if (localPath) {
        setIsLocal(true);
        try {
          const res = await invoke<{ file_url: string }>("start_local_file_stream", {
            filePath: localPath,
          });
          return res.file_url;
        } catch {
          return convertFileSrc(localPath);
        }
      }
      setIsLocal(false);

      const library = libraries.find((l) => l.id === track.libraryId);
      const matchingRoot =
        library?.remotePaths.find((p) =>
          track.remotePath.startsWith(p.replace(/\/$/, "") + "/")
        ) ?? library?.remotePaths[0] ?? "";

      const libRoot = matchingRoot.replace(/\/$/, "");
      const relPath = track.remotePath.startsWith(libRoot + "/")
        ? track.remotePath.slice(libRoot.length + 1)
        : track.remotePath.split("/").pop() ?? track.filename;

      const res = await invoke<{ file_url: string }>("start_stream_session", {
        configPath: rcloneConfigPath,
        remoteRoot: matchingRoot,
        filePath: relPath,
        sessionId: `audio-${track.id}`,
      });
      return res.file_url;
    },
    [rcloneConfigPath, libraries]
  );

  // Prefetch helper for the next track in the playlist
  const prefetchNextTrack = useCallback(
    (track: MediaItem | undefined) => {
      if (!track) {
        if (prefetchAudioRef.current) {
          prefetchAudioRef.current.pause();
          prefetchAudioRef.current.src = "";
          prefetchAudioRef.current = null;
        }
        prefetchTrackIdRef.current = null;
        prefetchUrlRef.current = null;
        return;
      }

      // Avoid re-fetching if already prefetching this track
      if (prefetchTrackIdRef.current === track.id) return;

      prefetchTrackIdRef.current = track.id;

      getStreamUrlForTrack(track)
        .then((url) => {
          if (prefetchTrackIdRef.current !== track.id) return;
          prefetchUrlRef.current = url;

          if (!prefetchAudioRef.current) {
            prefetchAudioRef.current = new Audio();
          }
          const pAudio = prefetchAudioRef.current;
          pAudio.preload = "auto";
          pAudio.src = url;
          pAudio.load();
        })
        .catch((err) => {
          console.warn("Next-track prefetch error:", err);
          prefetchTrackIdRef.current = null;
          prefetchUrlRef.current = null;
        });
    },
    [getStreamUrlForTrack]
  );

  // Global unmount cleanup: STOP active & prefetch playback immediately when closed
  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        audioRef.current = null;
      }
      if (prefetchAudioRef.current) {
        prefetchAudioRef.current.pause();
        prefetchAudioRef.current.src = "";
        prefetchAudioRef.current = null;
      }
      prefetchTrackIdRef.current = null;
      prefetchUrlRef.current = null;
    };
  }, []);

  // Track playback effect
  useEffect(() => {
    if (!currentTrack) return;

    let mounted = true;
    const nextTrack = playlist[currentIndex + 1];

    const saved = watchProgress[currentTrack.id];
    const initialPos = saved?.position ?? 0;

    // Attach event listeners directly to the active audio element
    const onTimeUpdate = () => {
      if (mounted && audioRef.current) setCurrentTime(audioRef.current.currentTime);
    };
    const onLoadedMetadata = () => {
      if (!mounted || !audioRef.current) return;
      setDuration(audioRef.current.duration);
      if (initialPos > 5 && initialPos < audioRef.current.duration - 5) {
        audioRef.current.currentTime = initialPos;
      }
    };
    const onEnded = () => {
      if (!mounted) return;
      setPlaying(false);
      if (audioRef.current) {
        updateWatchProgress({
          itemId: currentTrack.id,
          position: audioRef.current.duration,
          duration: audioRef.current.duration,
          completed: true,
          lastWatchedAt: Date.now(),
        });
      }
      if (currentIndex < playlist.length - 1) {
        setCurrentIndex((i) => i + 1);
      }
    };
    const onError = (e: Event) => {
      if (!mounted) return;
      const audioEl = e.target as HTMLAudioElement;
      const err = audioEl?.error;
      console.error("Audio playback error:", err ? { code: err.code, message: err.message } : null, "src:", audioEl?.src);
      setError(`Playback error: ${err?.message || "Unsupported format"}`);
      setLoading(false);
      setPlaying(false);
    };

    // Check if this track was already preloaded by the background prefetcher
    const isPreloaded =
      prefetchAudioRef.current &&
      prefetchTrackIdRef.current === currentTrack.id &&
      prefetchUrlRef.current;

    if (isPreloaded && prefetchAudioRef.current) {
      // Swap active audio element with preloaded one immediately!
      const oldAudio = audioRef.current;
      if (oldAudio) {
        oldAudio.pause();
        oldAudio.src = "";
      }

      const audio = prefetchAudioRef.current;
      audioRef.current = audio;
      prefetchAudioRef.current = null;
      prefetchTrackIdRef.current = null;
      const preloadedUrl = prefetchUrlRef.current!;
      prefetchUrlRef.current = null;

      setCurrentUrl(preloadedUrl);
      setLoading(false);
      setError(null);
      setCurrentTime(0);
      setDuration(audio.duration || 0);

      audio.addEventListener("timeupdate", onTimeUpdate);
      audio.addEventListener("loadedmetadata", onLoadedMetadata);
      audio.addEventListener("ended", onEnded);
      audio.addEventListener("error", onError);

      audio.volume = muted ? 0 : volume;
      audio
        .play()
        .then(() => {
          if (mounted) setPlaying(true);
        })
        .catch((err) => {
          if (mounted) {
            console.warn("Autoplay error or blocked on preloaded track:", err);
            setLoading(false);
          }
        });

      // Warm up the NEXT track in background
      prefetchNextTrack(nextTrack);

      return () => {
        mounted = false;
        audio.removeEventListener("timeupdate", onTimeUpdate);
        audio.removeEventListener("loadedmetadata", onLoadedMetadata);
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("error", onError);
      };
    }

    // Normal path (first track or non-preloaded track jump)
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    const audio = audioRef.current;
    audio.pause();

    setLoading(true);
    setCurrentTime(0);
    setDuration(0);
    setError(null);

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    getStreamUrlForTrack(currentTrack)
      .then((url) => {
        if (!mounted) return;
        setCurrentUrl(url);
        audio.src = url;
        audio.volume = muted ? 0 : volume;

        audio
          .play()
          .then(() => {
            if (mounted) {
              setPlaying(true);
              setLoading(false);
            }
          })
          .catch((err) => {
            if (mounted) {
              console.warn("Autoplay error or blocked:", err);
              setLoading(false);
            }
          });

        // Current track has started streaming; start prefetching the next track!
        prefetchNextTrack(nextTrack);
      })
      .catch((e) => {
        if (!mounted) return;
        console.error("Audio stream URL fetch error:", e);
        setError(`Stream failed: ${e instanceof Error ? e.message : String(e)}`);
        setLoading(false);
      });

    return () => {
      mounted = false;
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [currentIndex, currentTrack?.id, getStreamUrlForTrack, prefetchNextTrack, playlist]);

  // Periodic progress persistence
  useEffect(() => {
    if (!currentTrack) return;
    const interval = setInterval(() => {
      if (audioRef.current && duration > 0) {
        updateWatchProgress({
          itemId: currentTrack.id,
          position: audioRef.current.currentTime,
          duration: duration,
          completed: audioRef.current.currentTime / duration > 0.9,
          lastWatchedAt: Date.now(),
        });
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [currentTrack?.id, duration]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      audio.pause();
      setPlaying(false);
    }
  };

  const handleSeek = (seconds: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = seconds;
      setCurrentTime(seconds);
    }
  };

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    setMuted(vol === 0);
    if (audioRef.current) {
      audioRef.current.volume = vol;
      audioRef.current.muted = vol === 0;
    }
  };

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  const progressPct = duration ? (currentTime / duration) * 100 : 0;

  if (!currentTrack) return null;

  return (
    <motion.div
      initial={{ y: 80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: 80, opacity: 0 }}
      className="fixed bottom-0 left-0 right-0 z-40 bg-card/95 backdrop-blur-xl border-t border-white/10 shadow-2xl"
    >
      <div className="max-w-7xl mx-auto px-6 py-3 flex items-center justify-between gap-6">
        {/* Track Info */}
        <div className="flex items-center gap-4 min-w-0 w-64">
          <div className="w-12 h-12 rounded-lg bg-white/10 flex items-center justify-center overflow-hidden flex-shrink-0 border border-white/10">
            {posterSrc ? (
              <img src={posterSrc} alt={currentTrack.title} className="w-full h-full object-cover" />
            ) : (
              <Disc size={24} className="text-accent animate-spin-slow" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <p className="text-sm font-heading font-semibold text-white truncate">{currentTrack.title}</p>
              {isLocal && (
                <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex-shrink-0">
                  Local
                </span>
              )}
            </div>
            <p className="text-xs text-subtle font-body truncate">
              {currentTrack.author || currentTrack.artist || currentTrack.album || "Unknown Artist"}
            </p>
          </div>
        </div>

        {/* Center Controls & Seek Bar */}
        <div className="flex-1 max-w-xl flex flex-col items-center gap-1.5">
          {error ? (
            <span className="text-xs text-red-400">{error}</span>
          ) : (
            <>
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                  disabled={currentIndex === 0}
                  className="text-white/60 hover:text-white disabled:opacity-30 transition-colors"
                >
                  <SkipBack size={18} />
                </button>
                <button
                  onClick={togglePlay}
                  disabled={loading}
                  className="w-9 h-9 rounded-full bg-accent text-black flex items-center justify-center hover:scale-105 transition-transform"
                >
                  {loading ? (
                    <Loader2 size={18} className="animate-spin text-black" />
                  ) : playing ? (
                    <Pause size={18} className="fill-black" />
                  ) : (
                    <Play size={18} className="fill-black ml-0.5" />
                  )}
                </button>
                <button
                  onClick={() => setCurrentIndex((i) => Math.min(playlist.length - 1, i + 1))}
                  disabled={currentIndex === playlist.length - 1}
                  className="text-white/60 hover:text-white disabled:opacity-30 transition-colors"
                >
                  <SkipForward size={18} />
                </button>
              </div>

              <div className="w-full flex items-center gap-3">
                <span className="text-[11px] font-mono text-white/50">{formatTime(currentTime)}</span>
                <input
                  type="range"
                  min={0}
                  max={duration || 100}
                  value={currentTime}
                  onChange={(e) => handleSeek(parseFloat(e.target.value))}
                  className="flex-1 h-1 appearance-none rounded-full cursor-pointer bg-white/20"
                  style={{
                    background: `linear-gradient(to right, #E8A020 ${progressPct}%, rgba(255,255,255,0.2) ${progressPct}%)`,
                  }}
                />
                <span className="text-[11px] font-mono text-white/50">{formatTime(duration)}</span>
              </div>
            </>
          )}
        </div>

        {/* Right Volume & Actions */}
        <div className="flex items-center gap-3 w-80 justify-end">
          <div className="flex items-center gap-2">
            <button onClick={() => handleVolumeChange(muted ? 0.8 : 0)} className="text-white/70 hover:text-white">
              {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              className="w-16 h-1 appearance-none bg-white/20 rounded-full cursor-pointer"
            />
          </div>
          {currentTrack && (
            <div className="flex items-center gap-1.5">
              <FavoriteButton itemId={currentTrack.id} size="sm" />
              <AddToPlaylistButton items={currentTrack} size="sm" />
              <button
                onClick={() => downloadSingleItem(currentTrack)}
                title={`Download "${currentTrack.title}"`}
                className="p-1.5 rounded-lg border border-white/10 hover:bg-white/10 text-white/60 hover:text-white transition-colors"
              >
                <Download size={14} />
              </button>
            </div>
          )}
          <button
            onClick={() => {
              if (audioRef.current) {
                audioRef.current.pause();
              }
              onClose();
            }}
            className="p-1 rounded hover:bg-white/10 text-white/50 hover:text-white transition-colors ml-1"
          >
            <ChevronDown size={20} />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
