import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  Play, Pause, Volume2, VolumeX, Maximize, Minimize,
  SkipBack, SkipForward, ChevronLeft, Loader2, Headphones, Languages, X, Download, Check,
  ShieldCheck, RotateCw, Cast,
} from "lucide-react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStore, type MediaItem } from "../../store/appStore";
import { downloadSingleItem, getDownloadedFilePath, useDownloadStore } from "../../lib/downloadManager";
import { FavoriteButton } from "../../components/common/FavoriteButton";
import { AddToPlaylistButton } from "../../components/playlist/AddToPlaylistButton";
import { resolveWebStreamUrl } from "../../lib/streamResolver";
import { simklScrobble } from "../../lib/simkl";
import { useToastStore } from "../../store/toastStore";
import { useCastStore, initCastPoller } from "../../lib/cast";
import { CastModal } from "../../components/player/CastModal";
import {
  pickDefaultPlaybackVersion,
  getNextFallbackVersion,
  type MediaSourceVersion,
} from "../../lib/multiVersion";
import Hls from "hls.js";

function scrobblePlayback(action: "start" | "pause" | "stop", item: MediaItem, pct: number) {
  simklScrobble(action, item, pct);
}

type PlayerState = {
  playing: boolean;
  currentTime: number; // seconds
  duration: number; // seconds
  volume: number; // 0-1
  muted: boolean;
  fullscreen: boolean;
  buffering: boolean;
  showControls: boolean;
  error: string | null;
};

/// A libVLC track. `id` is a libVLC track id (not an ffprobe stream index) and
/// is what player_set_audio_track / player_set_subtitle_track expect.
type VlcTrack = {
  id: number;
  name: string;
};

/** Maps a preference like "eng"/"en"/"english" onto substrings libVLC may use. */
const LANGUAGE_ALIASES: Record<string, string[]> = {
  eng: ["english", "eng", "[en]"],
  en: ["english", "eng", "[en]"],
  english: ["english", "eng", "[en]"],
  jpn: ["japanese", "jpn", "[ja]"],
  ja: ["japanese", "jpn", "[ja]"],
  japanese: ["japanese", "jpn", "[ja]"],
  spa: ["spanish", "spa", "espa", "[es]"],
  es: ["spanish", "spa", "espa", "[es]"],
  fra: ["french", "fre", "fra", "[fr]"],
  fr: ["french", "fre", "fra", "[fr]"],
  deu: ["german", "ger", "deu", "[de]"],
  de: ["german", "ger", "deu", "[de]"],
};

const isWindows = typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent);

/** Detects if a filename, remote path, or stream URL indicates codecs/containers requiring native VLC */
function shouldForceVlc(
  filename?: string,
  streamUrl?: string,
  sourceUrl?: string,
  videoCodec?: string,
  audioCodec?: string,
  remotePath?: string
): boolean {
  if (isWindows) {
    if (streamUrl) {
      const sLower = streamUrl.toLowerCase();
      // On Windows, Chromium + hls.js handles .m3u8, direct MP4, WebM, etc.
      // Only force VLC for non-HTTP proprietary protocols
      if (sLower.startsWith("rtmp://") || sLower.startsWith("rtsp://") || sLower.startsWith("mms://")) {
        return true;
      }
    }
    if (!filename) return false;
    const lower = filename.toLowerCase();
    // Only force VLC on Windows for legacy containers Chromium cannot demux at all
    if (
      lower.endsWith(".avi") ||
      lower.endsWith(".wmv") ||
      lower.endsWith(".vob") ||
      lower.endsWith(".flv") ||
      lower.endsWith(".ts") ||
      lower.endsWith(".m2ts")
    ) {
      return true;
    }
    // Only force VLC for unsupported audio codecs (DTS, TrueHD)
    if (lower.includes("truehd") || lower.includes("dts")) {
      return true;
    }
    return false;
  }

  // Linux WebKitGTK path:
  // If explicitly HLS (.m3u8) or YouTube web stream, let HTML5 + hls.js handle it
  if (streamUrl) {
    const sLower = streamUrl.toLowerCase();
    if (
      sLower.includes(".m3u8") ||
      sLower.includes("/hls/") ||
      sLower.includes("googlevideo.com") ||
      sLower.includes("/videoplayback")
    ) {
      return false;
    }
  }

  const fnLower = (filename || "").toLowerCase();
  const rpLower = (remotePath || "").toLowerCase();
  const sLower = (streamUrl || "").toLowerCase();
  const srcLower = (sourceUrl || "").toLowerCase();
  const vc = (videoCodec || "").toLowerCase();
  const ac = (audioCodec || "").toLowerCase();

  // Codecs known to fail or stall in Linux WebKitGTK GStreamer
  if (
    vc.includes("hevc") ||
    vc.includes("h265") ||
    vc.includes("h.265") ||
    vc.includes("x265") ||
    vc.includes("av1") ||
    vc.includes("vp9") ||
    vc.includes("10bit") ||
    ac.includes("ac3") ||
    ac.includes("eac3") ||
    ac.includes("dts") ||
    ac.includes("truehd") ||
    ac.includes("flac") ||
    ac.includes("atmos") ||
    ac.includes("ddp")
  ) {
    return true;
  }

  // Containers incompatible or unstable in Linux WebKitGTK
  if (
    fnLower.endsWith(".mkv") ||
    fnLower.endsWith(".avi") ||
    fnLower.endsWith(".ts") ||
    fnLower.endsWith(".m2ts") ||
    fnLower.endsWith(".vob") ||
    fnLower.endsWith(".flv") ||
    fnLower.endsWith(".wmv") ||
    rpLower.endsWith(".mkv") ||
    rpLower.endsWith(".avi") ||
    rpLower.endsWith(".ts") ||
    rpLower.endsWith(".m2ts") ||
    sLower.includes(".mkv") ||
    srcLower.includes(".mkv")
  ) {
    return true;
  }

  // Codecs requiring native VLC's dav1d / libavcodec decoders
  if (
    fnLower.includes("av1") ||
    fnLower.includes("hevc") ||
    fnLower.includes("h265") ||
    fnLower.includes("h.265") ||
    fnLower.includes("x265") ||
    fnLower.includes("10bit") ||
    rpLower.includes("av1") ||
    rpLower.includes("hevc") ||
    rpLower.includes("h265") ||
    rpLower.includes("x265") ||
    rpLower.includes("10bit")
  ) {
    return true;
  }

  // Audio codecs that fail in WebKitGTK
  if (
    fnLower.includes("truehd") ||
    fnLower.includes("atmos") ||
    fnLower.includes("dts") ||
    fnLower.includes("ddp") ||
    fnLower.includes("eac3") ||
    fnLower.includes("ac3") ||
    rpLower.includes("truehd") ||
    rpLower.includes("atmos") ||
    rpLower.includes("dts") ||
    rpLower.includes("ddp") ||
    rpLower.includes("eac3") ||
    rpLower.includes("ac3")
  ) {
    return true;
  }

  return false;
}

/** Check media streams via fast ffprobe with max 1.8s timeout in Rust */
async function checkMediaRequiresVlc(fileUrl: string): Promise<boolean> {
  try {
    const info = await invoke<{
      streams?: Array<{ codec_type?: string; codec_name?: string }>;
      timed_out?: boolean;
    }>("get_media_info", { fileUrl });

    if (info?.timed_out) {
      // If remote probe took > 1.8s, don't stall — only hand off to VLC on Linux
      return !isWindows;
    }

    const streams = info?.streams ?? [];
    const audioStreams = streams.filter((s) => s.codec_type === "audio");

    if (isWindows) {
      // On Windows, Chromium handles AAC, MP3, Opus, Vorbis, FLAC, AC3, EAC3.
      // Only force VLC for codecs Chromium genuinely cannot decode (DTS, TrueHD).
      if (audioStreams.some((s) => ["dts", "truehd"].includes(s.codec_name?.toLowerCase() || ""))) {
        return true;
      }
      return false;
    }

    if (audioStreams.length > 1) return true;

    // Audio codecs unsupported by WebKitGTK
    if (audioStreams.some((s) => ["ac3", "eac3", "dts", "truehd", "flac"].includes(s.codec_name?.toLowerCase() || ""))) {
      return true;
    }

    // Video codecs unsupported by WebKitGTK
    const videoStream = streams.find((s) => s.codec_type === "video");
    if (videoStream && ["av1", "hevc", "h265", "vp9"].includes(videoStream.codec_name?.toLowerCase() || "")) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

type VlcTrackList = {
  audio: VlcTrack[];
  subtitle: VlcTrack[];
  current_audio: number;
  current_subtitle: number;
};

export function VideoPlayerPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { item, resumeAt, selectedVersion } = (location.state ?? {}) as {
    item: MediaItem;
    resumeAt?: number;
    selectedVersion?: MediaSourceVersion;
  };

  const [activeVersion, setActiveVersion] = useState<MediaSourceVersion | null>(() => {
    if (selectedVersion) return selectedVersion;
    if (item) return pickDefaultPlaybackVersion(item);
    return null;
  });

  useEffect(() => {
    if (selectedVersion) {
      setActiveVersion(selectedVersion);
    } else if (item) {
      setActiveVersion(pickDefaultPlaybackVersion(item));
    }
  }, [item?.id, selectedVersion]);

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);

  const { rcloneConfigPath, libraries, updateWatchProgress, watchProgress, playback, mediaItems, setAudioState } =
    useAppStore();

  const triggerSilentFallback = useCallback(
    (failedRemotePath: string): boolean => {
      if (!item) return false;
      const fallback = getNextFallbackVersion(item, failedRemotePath);
      if (fallback) {
        console.warn(`[multiVersion] Fallback triggered from ${failedRemotePath} to ${fallback.remoteName} (${fallback.remotePath})`);
        setActiveVersion(fallback);

        // When Streamtape fails and we fall back to DoodStream (Tier 2),
        // auto-heal Streamtape in the background with an iterated DMCA filename
        if (
          failedRemotePath.toLowerCase().includes("streamtape") &&
          (fallback.sourceType === "doodstream" || fallback.remoteName.toLowerCase().includes("dood"))
        ) {
          import("../../lib/doodstreamOffload").then(({ cloneDoodstreamToStreamtape }) => {
            cloneDoodstreamToStreamtape(item).catch((err) => {
              console.warn("Background auto-healing to Streamtape failed:", err);
            });
          });
        }

        return true;
      }
      return false;
    },
    [item]
  );

  // Stop background music/radio when starting video playback
  useEffect(() => {
    setAudioState(null);
    window.dispatchEvent(new CustomEvent("rcloneflix:stop-audio"));
  }, [setAudioState]);

  const parentLib = useMemo(
    () => libraries.find((l) => l.id === item?.libraryId),
    [libraries, item?.libraryId]
  );

  // Guard: If this item belongs to an expired shared pass library, immediately block playback
  useEffect(() => {
    if (!item?.libraryId) return;
    if (
      parentLib?.isSharedPass &&
      (parentLib.isExpired || (parentLib.expiresAt && Date.now() >= parentLib.expiresAt))
    ) {
      useToastStore.getState().addToast("This access pass has expired.", "error");
      navigate(-1);
    }
  }, [item?.libraryId, libraries, navigate]);

  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [useHtml5Video, setUseHtml5Video] = useState(true);

  const [rcloneStatus, setRcloneStatus] = useState<{
    state: string;
    message: string;
  }>({ state: "idle", message: "" });

  const [ps, setPs] = useState<PlayerState>({
    playing: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    fullscreen: false,
    buffering: true,
    showControls: true,
    error: null,
  });

  // Mirror of `ps` for event handlers that must not close over stale state.
  const psRef = useRef(ps);
  psRef.current = ps;

  // Track selection state. Only populated on the native VLC path — WebKitGTK's
  // <video> gives us no way to switch audio or subtitle tracks.
  const [audioTracks, setAudioTracks] = useState<VlcTrack[]>([]);
  const [subtitleTracks, setSubtitleTracks] = useState<VlcTrack[]>([]);
  const [activeAudioIndex, setActiveAudioIndex] = useState<number | null>(null);
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState<number | null>(null);
  const [showTrackMenu, setShowTrackMenu] = useState(false);
  const [downloadSuccess, setDownloadSuccess] = useState(false);
  const html5TimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const downloads = useDownloadStore((s) => s.downloads);
  const isDownloading = Object.values(downloads).some(
    (d) =>
      d.status === "downloading" &&
      (d.currentFile === item?.filename || d.title === (item?.showTitle ?? item?.title))
  );

  // ── Google Cast / Chromecast ───────────────────────────────────────────────
  const {
    status: castStatus,
    selectedDevice: castDevice,
  } = useCastStore();
  const [showCastModal, setShowCastModal] = useState(false);
  const [preparedCastStream, setPreparedCastStream] = useState<string | null>(null);

  useEffect(() => {
    initCastPoller();
  }, []);

  const openCastModal = async () => {
    if (!item) return;
    if (!streamUrl && !item.isSourceBookmark) {
      try {
        const library = libraries.find((l) => l.id === item.libraryId);
        const matchingRoot =
          library?.remotePaths.find((p) =>
            item.remotePath.startsWith(p.replace(/\/$/, "") + "/")
          ) ?? library?.remotePaths[0] ?? "";
        const libRoot = matchingRoot.replace(/\/$/, "");
        const relPath = item.remotePath.startsWith(libRoot + "/")
          ? item.remotePath.slice(libRoot.length + 1)
          : item.remotePath.split("/").pop() ?? item.filename;

        const res = await invoke<{ file_url: string }>("start_stream_session", {
          configPath: rcloneConfigPath || "",
          remoteRoot: matchingRoot,
          filePath: relPath,
          sessionId: `cast-${item.id}`,
        });
        if (res?.file_url) {
          setPreparedCastStream(res.file_url);
        }
      } catch (e) {
        console.warn("Failed preparing stream for cast:", e);
      }
    }
    setShowCastModal(true);
  };

  const mediaToCast = useMemo(() => {
    if (!item) return undefined;
    const url =
      streamUrl ||
      preparedCastStream ||
      (item.isSourceBookmark ? (item.sourceUrl || item.remotePath) : null);
    if (!url) return undefined;
    return {
      streamUrl: url,
      title: item.title,
      posterUrl: item.posterUrl || item.showPosterUrl,
      currentTime: ps.currentTime,
    };
  }, [item, streamUrl, preparedCastStream, ps.currentTime]);

  // ── Start playback & resolve stream URL ────────────────────────────────────

  // Where this item lives, kept so the <video> onError fallback can hand off to
  // VLC without recomputing it.
  const sourceRef = useRef<{ remoteRoot: string; relPath: string; startMs: number } | null>(null);
  const localPathRef = useRef<string | null>(null);
  const vlcStartedRef = useRef(false);
  const [isLocalPlayback, setIsLocalPlayback] = useState(false);

  // ── Next Episode & Up Next Overlay ─────────────────────────────────────────
  const [showUpNext, setShowUpNext] = useState(false);
  const [upNextCountdown, setUpNextCountdown] = useState(10);
  const hasDismissedUpNextRef = useRef(false);
  const upNextTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const nextEpisode = useMemo<MediaItem | null>(() => {
    if (!item) return null;

    // 1. Explicit series episodes queue from navigation
    const customQueue = (location.state?.seriesEpisodes || location.state?.playlist) as MediaItem[] | undefined;
    if (customQueue && customQueue.length > 1) {
      const idx = customQueue.findIndex(
        (x) =>
          x.id === item.id ||
          (x.sourceUrl && item.sourceUrl && x.sourceUrl === item.sourceUrl) ||
          (x.remotePath && item.remotePath && x.remotePath === item.remotePath)
      );
      if (idx >= 0 && idx + 1 < customQueue.length) {
        return customQueue[idx + 1];
      }
    }

    // 2. Library TV show episodes
    const isTv = item.libraryType === "tv" || item.season !== undefined || item.episode !== undefined;
    if (!isTv) return null;

    const allItems = Object.values(mediaItems);
    const siblings = allItems.filter((i) => {
      if (i.libraryType !== "tv") return false;
      if (item.showId && i.showId) return i.showId === item.showId;
      if (item.showTitle && i.showTitle) {
        return i.showTitle.toLowerCase().trim() === item.showTitle.toLowerCase().trim();
      }
      return false;
    });

    if (siblings.length <= 1) return null;

    siblings.sort((a, b) => {
      const sA = a.season ?? 1;
      const sB = b.season ?? 1;
      if (sA !== sB) return sA - sB;
      const eA = a.episode ?? 0;
      const eB = b.episode ?? 0;
      return eA - eB;
    });

    const currentIdx = siblings.findIndex((s) => s.id === item.id);
    if (currentIdx >= 0 && currentIdx + 1 < siblings.length) {
      return siblings[currentIdx + 1];
    }

    return null;
  }, [item, location.state, mediaItems]);

  const getReturnTarget = useCallback(() => {
    if (!item) return "/";
    if (item.libraryType === "tv" || item.season !== undefined || item.episode !== undefined) {
      if (item.showId) {
        return `/tv/show/${encodeURIComponent(item.showId)}`;
      }
      return "/tv";
    }
    if (item.libraryType === "movies") return "/movies";
    if (item.libraryType === "music") return "/music";
    if (item.isSourceBookmark || item.libraryId === "directplay") return "/directplay";
    return "/";
  }, [item]);

  const playNextItem = useCallback((targetItem: MediaItem) => {
    if (upNextTimerRef.current) {
      clearInterval(upNextTimerRef.current);
      upNextTimerRef.current = null;
    }
    setShowUpNext(false);
    hasDismissedUpNextRef.current = false;
    setUpNextCountdown(10);

    if (useHtml5Video && videoRef.current) {
      videoRef.current.pause();
    } else {
      invoke("player_stop").catch(() => {});
    }

    navigate("/play/video", {
      replace: true,
      state: {
        item: targetItem,
        resumeAt: 0,
        seriesEpisodes: location.state?.seriesEpisodes,
        playlist: location.state?.playlist,
      },
    });
  }, [useHtml5Video, navigate, location.state]);

  useEffect(() => {
    setShowUpNext(false);
    setUpNextCountdown(10);
    hasDismissedUpNextRef.current = false;
  }, [item?.id]);

  useEffect(() => {
    if (showUpNext && nextEpisode) {
      upNextTimerRef.current = setInterval(() => {
        setUpNextCountdown((prev) => {
          if (prev <= 1) {
            clearInterval(upNextTimerRef.current!);
            upNextTimerRef.current = null;
            playNextItem(nextEpisode);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } else {
      if (upNextTimerRef.current) {
        clearInterval(upNextTimerRef.current);
        upNextTimerRef.current = null;
      }
    }
    return () => {
      if (upNextTimerRef.current) {
        clearInterval(upNextTimerRef.current);
        upNextTimerRef.current = null;
      }
    };
  }, [showUpNext, nextEpisode, playNextItem]);

  const handlePlaybackEnded = useCallback(() => {
    if (!item) return;
    const dur = durationRef.current || psRef.current.duration;
    updateWatchProgress({
      itemId: item.id,
      position: dur,
      duration: dur,
      completed: true,
      lastWatchedAt: Date.now(),
    });
    if (dur > 0) {
      scrobblePlayback("stop", item, 100);
    }

    if (nextEpisode) {
      setShowUpNext(true);
      setUpNextCountdown(10);
    } else {
      // No next episode -> Cleanly navigate back to series page or library
      if (useHtml5Video && videoRef.current) {
        videoRef.current.pause();
      } else {
        invoke("player_stop").catch(() => {});
      }
      if (window.history.state && window.history.state.idx > 0) {
        navigate(-1);
      } else {
        navigate(getReturnTarget(), { replace: true });
      }
    }
  }, [item, nextEpisode, getReturnTarget, navigate, updateWatchProgress, useHtml5Video]);

  const handleBack = useCallback(() => {
    if (item) {
      const pos = currentTimeRef.current;
      const dur = durationRef.current;
      updateWatchProgress({
        itemId: item.id,
        position: pos,
        duration: dur,
        completed: dur > 0 && pos / dur > 0.9,
        lastWatchedAt: Date.now(),
      });
      if (dur > 0) {
        scrobblePlayback("stop", item, (pos / dur) * 100);
      }
    }
    if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate(getReturnTarget(), { replace: true });
    }
  }, [item, navigate, getReturnTarget, updateWatchProgress]);



  /**
   * Pick the track whose name matches the user's preferred language.
   * libVLC names look like "Track 1 - [English]" or "English"; ffprobe-style
   * codes ("eng") are matched through a small alias table.
   */
  const findPreferredTrack = useCallback(
    (tracks: VlcTrack[], preference: string): VlcTrack | undefined => {
      const pref = preference.trim().toLowerCase();
      if (!pref || tracks.length === 0) return undefined;
      const aliases = LANGUAGE_ALIASES[pref] ?? [pref];
      return tracks.find((t) => {
        const name = t.name.toLowerCase();
        return t.id !== -1 && aliases.some((a) => name.includes(a));
      });
    },
    []
  );

  const loadVlcTracks = useCallback(async () => {
    try {
      const tracks = await invoke<VlcTrackList>("player_get_tracks");
      setAudioTracks(tracks.audio);
      setSubtitleTracks(tracks.subtitle);

      // Honour the preferred audio language so dual-audio releases don't
      // default to whatever track the muxer happened to put first.
      const validAudio = tracks.audio.filter((t) => t.id > 0);
      const preferred = findPreferredTrack(tracks.audio, playback.preferredAudioLanguage);
      const chosenAudio =
        preferred ?? (tracks.current_audio <= 0 && validAudio.length > 0 ? validAudio[0] : null);

      if (chosenAudio && chosenAudio.id !== tracks.current_audio) {
        await invoke("player_set_audio_track", { trackId: chosenAudio.id }).catch(() => {});
        setActiveAudioIndex(chosenAudio.id);
      } else {
        setActiveAudioIndex(tracks.current_audio);
      }

      const preferredSub = findPreferredTrack(
        tracks.subtitle,
        playback.preferredSubtitleLanguage
      );
      if (preferredSub) {
        await invoke("player_set_subtitle_track", { trackId: preferredSub.id }).catch(() => {});
        setActiveSubtitleIndex(preferredSub.id);
      } else {
        setActiveSubtitleIndex(
          tracks.current_subtitle === -1 ? null : tracks.current_subtitle
        );
      }
      return tracks;
    } catch {
      return null;
    }
  }, [findPreferredTrack, playback.preferredAudioLanguage, playback.preferredSubtitleLanguage]);

  const startVlcPlayback = useCallback(async (customLocalPath?: string) => {
    const src = sourceRef.current;
    const localFile = customLocalPath ?? localPathRef.current;
    if ((!src && !localFile) || vlcStartedRef.current) return;
    vlcStartedRef.current = true;
    try {
      const currentSec = currentTimeRef.current;
      const startMs = currentSec > 5 ? Math.round(currentSec * 1000) : (src?.startMs ?? 0);
      if (localFile) {
        await invoke("open_local_media", {
          filePath: localFile,
          startMs,
        });
      } else if (src) {
        await invoke("open_media", {
          configPath: rcloneConfigPath,
          remoteRoot: src.remoteRoot,
          filePath: src.relPath,
          startMs,
        });
      }
      const initialVol = psRef.current.muted ? 0 : Math.round((psRef.current.volume ?? 1) * 100);
      await invoke("player_set_volume", { vol: initialVol }).catch(() => {});

      setUseHtml5Video(false);
      setStreamUrl(null);
      setLoading(false);
      setPs((s) => ({ ...s, error: null }));

      // libVLC only knows the track list once the media is actually open, and
      // there is no "media parsed" event exposed here — poll briefly instead.
      for (const delay of [900, 1800, 3200]) {
        await new Promise((r) => setTimeout(r, delay));
        const tracks = await loadVlcTracks();
        if (tracks && tracks.audio.length > 0) break;
      }
    } catch (err) {
      const currentPath = activeVersion?.remotePath || item?.remotePath || "";
      if (triggerSilentFallback(currentPath)) return;
      vlcStartedRef.current = false;
      setPs((s) => ({ ...s, error: String(err), buffering: false }));
      setLoading(false);
    }
  }, [rcloneConfigPath, loadVlcTracks, triggerSilentFallback, activeVersion, item]);

  useEffect(() => {
    if (!item) return;

    const targetPath = activeVersion?.remotePath || item.remotePath;

    // 0. Handle Web Stream Bookmarks (DirectPlay 0 MB storage)
    if (item.isSourceBookmark) {
      const existing = watchProgress[item.id];
      const startMs = Math.round((resumeAt ?? existing?.position ?? 0) * 1000);
      const rawUrl = item.sourceUrl || item.remotePath;
      vlcStartedRef.current = false;
      sourceRef.current = null;
      setIsLocalPlayback(false);

      resolveWebStreamUrl(rawUrl).then(async (resolvedStream) => {
        localPathRef.current = resolvedStream;

        if (
          playback.videoEngine === "vlc" ||
          shouldForceVlc(item.filename, resolvedStream, rawUrl, item.videoCodec, item.audioCodec, targetPath)
        ) {
          void startVlcPlayback(resolvedStream);
          return;
        }

        // Try HTML5 video (clean direct web stream)
        setStreamUrl(resolvedStream);
        setLoading(false);
      }).catch((err) => {
        console.error("Failed resolving stream bookmark:", err);
        void startVlcPlayback(rawUrl);
      });

      return () => {
        invoke("player_stop").catch(() => {});
      };
    }

    // Direct HTTP/HTTPS remote streams (e.g. Real-Debrid CDN links, offload workers, direct web streams)
    if (targetPath.startsWith("http://") || targetPath.startsWith("https://")) {
      const activeStream = targetPath;
      localPathRef.current = null;
      setIsLocalPlayback(false);
      sourceRef.current = null;
      vlcStartedRef.current = false;
      if (
        playback.videoEngine === "vlc" ||
        shouldForceVlc(item.filename, activeStream, undefined, item.videoCodec, item.audioCodec, targetPath)
      ) {
        void startVlcPlayback(activeStream);
        return;
      }
      setStreamUrl(activeStream);
      setLoading(false);
      return;
    }

    // Explorer file preview or standalone stream without a persistent library
    if (item.libraryId === "explorer" || (!libraries.some((l) => l.id === item.libraryId) && item.streamUrl)) {
      const activeStream = item.streamUrl || "";
      if (!activeStream) {
        setPs((s) => ({ ...s, error: "Stream URL not available for file preview", buffering: false }));
        setLoading(false);
        return;
      }
      if (
        playback.videoEngine === "vlc" ||
        shouldForceVlc(item.filename, activeStream, undefined, item.videoCodec, item.audioCodec, targetPath)
      ) {
        void startVlcPlayback(activeStream);
        return;
      }
      setStreamUrl(activeStream);
      setLoading(false);
      return;
    }

    const isStreamtape = targetPath.toLowerCase().startsWith("streamtape:");

    let matchingRoot: string;
    let relPath: string;

    if (isStreamtape) {
      matchingRoot = "streamtape:";
      relPath = targetPath.slice("streamtape:".length).replace(/^\/+/, "");
    } else {
      const library = libraries.find((l) => l.id === (activeVersion?.libraryId || item.libraryId));
      if (!library) {
        setPs((s) => ({ ...s, error: "Library not found", buffering: false }));
        setLoading(false);
        return;
      }

      matchingRoot =
        library.remotePaths.find((p) =>
          targetPath.startsWith(p.replace(/\/$/, "") + "/")
        ) ?? library.remotePaths[0];

      const libRoot = matchingRoot.replace(/\/$/, "");
      relPath = targetPath.startsWith(libRoot + "/")
        ? targetPath.slice(libRoot.length + 1)
        : targetPath.split("/").pop() ?? item.filename;
    }

    const existing = watchProgress[item.id];
    const startMs = Math.round((resumeAt ?? existing?.position ?? 0) * 1000);

    sourceRef.current = { remoteRoot: matchingRoot, relPath, startMs };
    vlcStartedRef.current = false;

    // 1. Check if downloaded locally first (< 0.2ms)
    getDownloadedFilePath(item).then(async (localPath) => {
      if (localPath) {
        localPathRef.current = localPath;
        setIsLocalPlayback(true);

        if (
          playback.videoEngine === "vlc" ||
          shouldForceVlc(item.filename, undefined, undefined, item.videoCodec, item.audioCodec, localPath)
        ) {
          void startVlcPlayback(localPath);
          return;
        }

        if (playback.videoEngine === "auto") {
          setProbing(true);
          const requiresVlc = await checkMediaRequiresVlc(localPath);
          setProbing(false);
          if (requiresVlc) {
            await startVlcPlayback(localPath);
            return;
          }
        }

        try {
          const res = await invoke<{ file_url: string }>("start_local_file_stream", {
            filePath: localPath,
          });
          setStreamUrl(res.file_url);
        } catch {
          await startVlcPlayback(localPath);
        }
        setLoading(false);
        return;
      }

      // 2. Check if directly accessible through an active local FUSE mount (< 0.5ms)
      const fusePath = await invoke<string | null>("check_fuse_path", {
        remoteRoot: matchingRoot,
        filePath: relPath,
      }).catch(() => null);

      if (fusePath) {
        localPathRef.current = fusePath;
        setIsLocalPlayback(true);

        if (
          playback.videoEngine === "vlc" ||
          shouldForceVlc(item.filename, undefined, undefined, item.videoCodec, item.audioCodec, fusePath)
        ) {
          void startVlcPlayback(fusePath);
          return;
        }

        if (playback.videoEngine === "auto") {
          setProbing(true);
          const requiresVlc = await checkMediaRequiresVlc(fusePath);
          setProbing(false);
          if (requiresVlc) {
            await startVlcPlayback(fusePath);
            return;
          }
        }

        try {
          const res = await invoke<{ file_url: string }>("start_local_file_stream", {
            filePath: fusePath,
          });
          setStreamUrl(res.file_url);
        } catch {
          await startVlcPlayback(fusePath);
        }
        setLoading(false);
        return;
      }

      // 3. Fallback to remote cloud stream
      localPathRef.current = null;
      setIsLocalPlayback(false);

      if (
        playback.videoEngine === "vlc" ||
        shouldForceVlc(item.filename, undefined, undefined, item.videoCodec, item.audioCodec, targetPath)
      ) {
        void startVlcPlayback();
        return;
      }

      // Get HTTP stream session URL for flicker-free HTML5 video playback
      invoke<{ file_url: string; local_path?: string | null }>("start_stream_session", {
        configPath: rcloneConfigPath,
        remoteRoot: matchingRoot,
        filePath: relPath,
        sessionId: `player-${item.id}`,
      })
        .then(async (res) => {
          if (res.local_path) {
            localPathRef.current = res.local_path;
            setIsLocalPlayback(true);
          }

          if (playback.videoEngine === "auto") {
            const ext = item.filename.split(".").pop()?.toLowerCase() || "";
            const isStandardWeb = isWindows && ["mp4", "m4v", "webm"].includes(ext);
            if (!isStandardWeb) {
              setProbing(true);
              const requiresVlc = await checkMediaRequiresVlc(res.file_url);
              setProbing(false);
              if (requiresVlc) {
                await startVlcPlayback(res.local_path ?? undefined);
                return;
              }
            }
          }
          setStreamUrl(res.file_url);
          setLoading(false);
        })
        .catch(() => {
          if (triggerSilentFallback(targetPath)) return;
          // HTTP stream unavailable — hand straight off to native VLC.
          void startVlcPlayback();
        });
    });

    return () => {
      invoke("player_stop").catch(() => {});
    };
  }, [item?.id, activeVersion?.remotePath, playback.videoEngine]);

  // ── Native VLC playback events (only active on the VLC path) ───────────────

  useEffect(() => {
    if (useHtml5Video) return;

    const unlisteners: Array<() => void> = [];

    listen<{ time_ms: number; duration_ms: number }>("vlc:time", (ev) => {
      const timeS = ev.payload.time_ms / 1000;
      const durS = ev.payload.duration_ms / 1000;
      currentTimeRef.current = timeS;
      if (durS > 0) durationRef.current = durS;
      setPs((s) => ({
        ...s,
        currentTime: timeS,
        duration: durS > 0 ? durS : s.duration,
      }));

      if (
        nextEpisode &&
        !hasDismissedUpNextRef.current &&
        durS > 60 &&
        timeS >= durS - 15
      ) {
        setShowUpNext(true);
      }
    }).then((fn) => unlisteners.push(fn));

    listen<{ playing: boolean; buffering: boolean; ended: boolean }>("vlc:state", (ev) => {
      const { playing, buffering, ended } = ev.payload;
      setPs((s) => ({ ...s, playing, buffering, ...(ended ? { playing: false } : {}) }));
      if (ended) {
        handlePlaybackEnded();
      }
    }).then((fn) => unlisteners.push(fn));

    listen<{ message: string }>("vlc:error", (ev) => {
      let msg = ev.payload.message;
      if (
        item?.sourceProvider === "Apollo Group TV" ||
        item?.sourceUrl?.includes("tvnow.best") ||
        item?.sourceUrl?.includes("starlite.best") ||
        item?.remotePath?.includes("tvnow.best")
      ) {
        msg = "Apollo Group Notice: Stream playback requires an active paid subscription (Apollo returns 'For subscriptions only' on trial accounts). The channel catalog and EPG guide are fully loaded.";
      }
      setPs((s) => ({ ...s, error: msg, buffering: false }));
    }).then((fn) => unlisteners.push(fn));

    return () => {
      unlisteners.forEach((fn) => fn());
    };
  }, [useHtml5Video]);

  // ── HTML5 Video Handlers ───────────────────────────────────────────────────

  const isHls = Boolean(
    streamUrl &&
      (streamUrl.includes(".m3u8") ||
        streamUrl.includes("/hls/") ||
        streamUrl.includes("m3u8") ||
        (streamUrl.includes("/stream?") &&
          (streamUrl.toLowerCase().includes(".m3u8") ||
            streamUrl.toLowerCase().includes("%2em3u8"))))
  );

  // HLS stream handler
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamUrl || !useHtml5Video) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    if (isHls && Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
      }
      const hls = new Hls({
        enableWorker: false,
        lowLatencyMode: true,
      });
      hlsRef.current = hls;
      hls.loadSource(streamUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setLoading(false);
        setPs((s) => ({ ...s, buffering: false }));
        video.play().then(() => {
          setPs((s) => ({ ...s, playing: true }));
        }).catch((e) => console.warn("HLS autoplay prevented:", e));
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          console.error("HLS video fatal error:", data);
          hls.destroy();
          hlsRef.current = null;
          // Fallback to VLC on Linux WebKitGTK only (avoid Windows airspace overdraw)
          if (!isWindows) {
            setStreamUrl(null);
            void startVlcPlayback();
          } else {
            setPs((s) => ({
              ...s,
              error: `Stream error: ${data.details || "Failed to load stream"}. Please try another server mirror.`,
              buffering: false,
            }));
          }
        }
      });

      return () => {
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
      };
    } else if (isHls && video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = streamUrl;
    }
  }, [streamUrl, useHtml5Video, isHls, startVlcPlayback]);

  // HTML5 stall watchdog: if metadata doesn't load in 3.5s, switch to native VLC (Linux only)
  useEffect(() => {
    if (useHtml5Video && streamUrl && !isWindows) {
      if (html5TimeoutRef.current) clearTimeout(html5TimeoutRef.current);
      html5TimeoutRef.current = setTimeout(() => {
        if (loading || psRef.current.buffering) {
          console.warn("HTML5 video stream stalled after 3.5s — falling back to native VLC");
          setStreamUrl(null);
          void startVlcPlayback();
        }
      }, 3500);
    }
    return () => {
      if (html5TimeoutRef.current) clearTimeout(html5TimeoutRef.current);
    };
  }, [useHtml5Video, streamUrl, loading, startVlcPlayback]);

  const handleVideoLoadedMetadata = () => {
    if (html5TimeoutRef.current) {
      clearTimeout(html5TimeoutRef.current);
      html5TimeoutRef.current = null;
    }
    const video = videoRef.current;
    if (!video) return;
    durationRef.current = video.duration;

    const existing = item ? watchProgress[item.id] : undefined;
    const initialTime = resumeAt ?? existing?.position ?? 0;
    if (initialTime > 5) video.currentTime = initialTime;

    setLoading(false);
    setPs((s) => ({
      ...s,
      duration: video.duration,
      buffering: false,
    }));
    video.play().then(() => setPs((s) => ({ ...s, playing: true }))).catch(() => {});
  };

  const handleVideoTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    currentTimeRef.current = video.currentTime;
    setPs((s) => ({ ...s, currentTime: video.currentTime }));

    if (
      nextEpisode &&
      !hasDismissedUpNextRef.current &&
      video.duration > 60 &&
      video.currentTime >= video.duration - 15
    ) {
      setShowUpNext(true);
    }
  };

  // ── Track Selector ─────────────────────────────────────────────────────────

  const handleSelectAudioTrack = (trackId: number) => {
    setActiveAudioIndex(trackId);
    invoke("player_set_audio_track", { trackId }).catch((e) =>
      setPs((s) => ({ ...s, error: `Could not switch audio track: ${e}` }))
    );
  };

  const handleSelectSubtitleTrack = (trackId: number | null) => {
    setActiveSubtitleIndex(trackId);
    invoke("player_set_subtitle_track", { trackId: trackId ?? -1 }).catch((e) =>
      setPs((s) => ({ ...s, error: `Could not switch subtitles: ${e}` }))
    );
  };

  // ── Progress saving every 10 s ──────────────────────────────────────────────

  useEffect(() => {
    if (!item) return;
    progressTimerRef.current = setInterval(() => {
      const pos = currentTimeRef.current;
      const dur = durationRef.current;
      if (!dur) return;
      updateWatchProgress({
        itemId: item.id,
        position: pos,
        duration: dur,
        completed: dur > 0 && pos / dur > 0.9,
        lastWatchedAt: Date.now(),
      });
    }, 10000);
    return () => {
      if (progressTimerRef.current) clearInterval(progressTimerRef.current);
      const pos = currentTimeRef.current;
      const dur = durationRef.current;
      if (dur > 0) {
        updateWatchProgress({
          itemId: item.id,
          position: pos,
          duration: dur,
          completed: pos / dur > 0.9,
          lastWatchedAt: Date.now(),
        });
        scrobblePlayback("stop", item, (pos / dur) * 100);
      }
    };
  }, [item?.id]);

  // Keep focus on window so keyboard shortcuts remain interactive
  useEffect(() => {
    window.focus();
  }, []);

  const showControlsTemp = useCallback(() => {
    window.focus();
    setPs((s) => ({ ...s, showControls: true }));
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = setTimeout(() => {
      setPs((s) => ({ ...s, showControls: s.playing ? false : true }));
    }, 3000);
  }, []);

  const togglePlay = useCallback(() => {
    const curPct = durationRef.current > 0 ? (currentTimeRef.current / durationRef.current) * 100 : 0;
    if (useHtml5Video && videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play();
        setPs((s) => ({ ...s, playing: true }));
        if (item) scrobblePlayback("start", item, curPct);
      } else {
        videoRef.current.pause();
        setPs((s) => ({ ...s, playing: false }));
        if (item) scrobblePlayback("pause", item, curPct);
      }
    } else {
      setPs((s) => {
        if (s.playing) {
          invoke("player_pause").catch(() => {});
          if (item) scrobblePlayback("pause", item, curPct);
          return { ...s, playing: false };
        } else {
          invoke("player_play").catch(() => {});
          if (item) scrobblePlayback("start", item, curPct);
          return { ...s, playing: true };
        }
      });
    }
    showControlsTemp();
  }, [useHtml5Video, showControlsTemp, item]);

  const skipBy = useCallback(
    (secs: number) => {
      if (useHtml5Video && videoRef.current) {
        const next = Math.max(0, Math.min(durationRef.current, videoRef.current.currentTime + secs));
        videoRef.current.currentTime = next;
        setPs((s) => ({ ...s, currentTime: next }));
      } else {
        setPs((s) => {
          const next = Math.max(0, Math.min(s.duration, s.currentTime + secs));
          invoke("player_seek", { ms: Math.round(next * 1000) }).catch(() => {});
          return { ...s, currentTime: next };
        });
      }
      showControlsTemp();
    },
    [useHtml5Video, showControlsTemp]
  );

  const setVolume = useCallback(
    (vol: number, muted: boolean) => {
      const effective = muted ? 0 : vol;
      if (useHtml5Video && videoRef.current) {
        videoRef.current.volume = effective;
        videoRef.current.muted = muted;
      } else {
        invoke("player_set_volume", { vol: Math.round(effective * 100) }).catch(() => {});
      }
      setPs((s) => ({ ...s, volume: vol, muted }));
    },
    [useHtml5Video]
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen().catch(() => {});
      setPs((s) => ({ ...s, fullscreen: true }));
    } else {
      document.exitFullscreen().catch(() => {});
      setPs((s) => ({ ...s, fullscreen: false }));
    }
  }, []);

  const handleSeek = useCallback(
    (seconds: number) => {
      currentTimeRef.current = seconds;
      if (useHtml5Video && videoRef.current) {
        videoRef.current.currentTime = seconds;
      } else {
        invoke("player_seek", { ms: Math.round(seconds * 1000) }).catch(() => {});
      }
      setPs((s) => ({ ...s, currentTime: seconds }));
    },
    [useHtml5Video]
  );

  // ── Keyboard shortcuts ──────────────────────────────────────────────────────

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Don't hijack typing in a field (there are none today, but the player
      // is a full-screen surface and this is cheap insurance).
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

      switch (e.key) {
        case " ":
        case "k":
        case "K":
          e.preventDefault();
          togglePlay();
          break;
        case "ArrowRight":
        case "l":
        case "L":
          e.preventDefault();
          skipBy(10);
          break;
        case "ArrowLeft":
        case "j":
        case "J":
          e.preventDefault();
          skipBy(-10);
          break;
        case "ArrowUp":
          e.preventDefault();
          setVolume(Math.min(1, Math.round((psRef.current.volume + 0.05) * 100) / 100), false);
          break;
        case "ArrowDown":
          e.preventDefault();
          setVolume(Math.max(0, Math.round((psRef.current.volume - 0.05) * 100) / 100), false);
          break;
        case "f":
        case "F":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "m":
        case "M":
          e.preventDefault();
          setVolume(psRef.current.volume, !psRef.current.muted);
          break;
        case "Escape":
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
            setPs((s) => ({ ...s, fullscreen: false }));
          } else {
            handleBack();
          }
          break;
        default:
          return;
      }
      showControlsTemp();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, skipBy, toggleFullscreen, setVolume, handleBack, showControlsTemp]);

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    if (h > 0)
      return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  const progressPct = ps.duration ? (ps.currentTime / ps.duration) * 100 : 0;

  if (!item) {
    return (
      <div className="fixed inset-0 bg-black flex items-center justify-center">
        <p className="text-white font-body">No media selected.</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 bg-black flex items-center justify-center select-none overflow-hidden"
      onMouseMove={showControlsTemp}
      style={{ cursor: ps.showControls ? "default" : "none" }}
    >
      {/* HTML5 Video Element (Primary Engine - Flicker Free) */}
      {useHtml5Video && streamUrl && (
        <video
          ref={videoRef}
          src={isHls && Hls.isSupported() ? undefined : streamUrl}
          className="w-full h-full object-contain"
          onLoadedMetadata={handleVideoLoadedMetadata}
          onTimeUpdate={handleVideoTimeUpdate}
          onWaiting={() => setPs((s) => ({ ...s, buffering: true }))}
          onPlaying={() => setPs((s) => ({ ...s, buffering: false, playing: true }))}
          onPause={() => setPs((s) => ({ ...s, playing: false }))}
          onEnded={handlePlaybackEnded}
          onError={() => {
            if (isHls && Hls.isSupported()) return;
            const currentPath = activeVersion?.remotePath || item.remotePath;
            if (triggerSilentFallback(currentPath)) return;
            // Codec the webview can't decode (HEVC, AC3/DTS…) — hand off to VLC.
            if (hlsRef.current) {
              hlsRef.current.destroy();
              hlsRef.current = null;
            }
            setStreamUrl(null);
            void startVlcPlayback();
          }}
        />
      )}

      {/* Loading */}
      {loading && (
        <div className="absolute inset-0 bg-black flex flex-col items-center justify-center gap-4 z-10">
          <Loader2 size={40} className="text-accent animate-spin" />
          <p className="text-white/70 font-body text-sm">
            {probing ? "Checking audio tracks…" : "Loading media stream…"}
          </p>
        </div>
      )}

      {/* Error */}
      {ps.error && (
        <div className="absolute inset-0 bg-black flex flex-col items-center justify-center gap-4 z-10 px-8">
          <p className="text-danger font-body text-center">{ps.error}</p>
          <button onClick={handleBack} className="btn-secondary mt-2">
            Go Back
          </button>
        </div>
      )}

      {/* Buffering spinner */}
      {ps.buffering && !loading && !ps.error && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
          <Loader2 size={48} className="text-white/50 animate-spin" />
        </div>
      )}

      {/* Click overlay for play/pause */}
      {!ps.error && (
        <div className="absolute inset-0 z-20" onClick={togglePlay} />
      )}

      {/* Controls Overlay */}
      <AnimatePresence>
        {ps.showControls && !ps.error && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="absolute inset-0 pointer-events-none z-30 flex flex-col justify-between"
          >
            {/* Top Bar */}
            <div className="h-24 bg-gradient-to-b from-black/90 via-black/50 to-transparent pointer-events-auto flex items-center justify-between px-6">
              <div className="flex items-center gap-4">
                <button
                  onClick={handleBack}
                  className="p-2 rounded-full hover:bg-white/10 text-white/80 hover:text-white transition-colors"
                >
                  <ChevronLeft size={26} />
                </button>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-white font-body font-semibold text-base">
                      {item.showTitle ?? item.title}
                    </p>
                    {isLocalPlayback ? (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                        Local File
                      </span>
                    ) : parentLib?.isSharedPass ? (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/30">
                        Cloud Fast Stream
                      </span>
                    ) : activeVersion?.sourceType === "streamtape" ? (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/30">
                        Streamtape CDN
                      </span>
                    ) : activeVersion?.sourceType === "doodstream" ? (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">
                        DoodStream CDN
                      </span>
                    ) : activeVersion?.remoteName ? (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
                        {activeVersion.remoteName}
                      </span>
                    ) : null}
                  </div>
                  {item.season && item.episode && (
                    <p className="text-white/60 font-body text-xs">
                      S{String(item.season).padStart(2, "0")}E
                      {String(item.episode).padStart(2, "0")}
                      {item.episodeTitle ? ` · ${item.episodeTitle}` : ""}
                    </p>
                  )}
                </div>
              </div>

              {(audioTracks.length > 0 || subtitleTracks.length > 0) && (
                <div className="relative">
                  <button
                    onClick={() => setShowTrackMenu(!showTrackMenu)}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-colors ${
                      showTrackMenu
                        ? "bg-accent border-accent text-black font-medium"
                        : "bg-white/10 hover:bg-white/20 border-white/15 text-white"
                    }`}
                  >
                    <Headphones size={16} />
                    <span className="text-xs font-body">Audio & Subtitles</span>
                  </button>

                  {/* Tracks Popover Menu */}
                  {showTrackMenu && (
                    <div className="absolute right-0 top-12 w-64 bg-card border border-white/15 rounded-xl shadow-2xl p-3 z-50 flex flex-col gap-3">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2">
                        <span className="text-xs font-heading font-semibold text-white">Audio & Subtitles</span>
                        <button onClick={() => setShowTrackMenu(false)} className="text-white/50 hover:text-white">
                          <X size={14} />
                        </button>
                      </div>

                      {/* Audio Tracks */}
                      {audioTracks.length > 0 && (
                        <div>
                          <p className="text-[10px] font-mono uppercase tracking-wider text-white/40 mb-1.5">Audio Tracks</p>
                          <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                            {audioTracks.map((tr) => (
                              <button
                                key={tr.id}
                                onClick={() => handleSelectAudioTrack(tr.id)}
                                className={`text-left text-xs px-2.5 py-1.5 rounded-md flex items-center justify-between transition-colors ${
                                  activeAudioIndex === tr.id
                                    ? "bg-accent/20 text-accent font-medium"
                                    : "hover:bg-white/5 text-white/80"
                                }`}
                              >
                                <span>{tr.name || `Track ${tr.id}`}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Subtitle Tracks */}
                      {subtitleTracks.length > 0 && (
                        <div>
                          <p className="text-[10px] font-mono uppercase tracking-wider text-white/40 mb-1.5">Subtitles</p>
                          <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                            <button
                              onClick={() => handleSelectSubtitleTrack(null)}
                              className={`text-left text-xs px-2.5 py-1.5 rounded-md transition-colors ${
                                activeSubtitleIndex === null
                                  ? "bg-accent/20 text-accent font-medium"
                                  : "hover:bg-white/5 text-white/80"
                              }`}
                            >
                              Off
                            </button>
                            {subtitleTracks
                              .filter((tr) => tr.id !== -1)
                              .map((tr) => (
                                <button
                                  key={tr.id}
                                  onClick={() => handleSelectSubtitleTrack(tr.id)}
                                  className={`text-left text-xs px-2.5 py-1.5 rounded-md flex items-center justify-between transition-colors ${
                                    activeSubtitleIndex === tr.id
                                      ? "bg-accent/20 text-accent font-medium"
                                      : "hover:bg-white/5 text-white/80"
                                  }`}
                                >
                                  <span>{tr.name || `Subtitle ${tr.id}`}</span>
                                </button>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Bottom Controls Bar */}
            <div className="bg-gradient-to-t from-black/95 via-black/70 to-transparent pt-16 px-6 pb-6 pointer-events-auto">
                  {/* Seek Bar */}
                  <div className="relative mb-3 group/seek">
                    <input
                      type="range"
                      min={0}
                      max={ps.duration || 100}
                      value={ps.currentTime}
                      onChange={(e) => handleSeek(parseFloat(e.target.value))}
                      className="w-full h-1.5 appearance-none rounded-full cursor-pointer
                        [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5
                        [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full
                        [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:opacity-0
                        group-hover/seek:[&::-webkit-slider-thumb]:opacity-100 transition-all"
                      style={{
                        background: `linear-gradient(to right, #E8A020 ${progressPct}%, rgba(255,255,255,0.2) ${progressPct}%)`,
                      }}
                    />
                  </div>

                  <div className="flex items-center gap-4">
                    <button
                      onClick={() => skipBy(-10)}
                      className="text-white/70 hover:text-white transition-colors"
                    >
                      <SkipBack size={20} />
                    </button>
                    <button
                      onClick={togglePlay}
                      className="w-10 h-10 rounded-full bg-accent hover:bg-accent-hover text-black flex items-center justify-center transition-transform hover:scale-105"
                    >
                      {ps.playing ? (
                        <Pause size={20} className="fill-black" />
                      ) : (
                        <Play size={20} className="fill-black ml-0.5" />
                      )}
                    </button>
                    <button
                      onClick={() => skipBy(10)}
                      className="text-white/70 hover:text-white transition-colors"
                    >
                      <SkipForward size={20} />
                    </button>
                    <span className="text-white/70 font-mono text-xs ml-2">
                      {formatTime(ps.currentTime)} / {formatTime(ps.duration)}
                    </span>

                    <div className="flex-1" />

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setVolume(ps.volume, !ps.muted)}
                        className="text-white/70 hover:text-white transition-colors"
                      >
                        {ps.muted || ps.volume === 0 ? (
                          <VolumeX size={20} />
                        ) : (
                          <Volume2 size={20} />
                        )}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={ps.muted ? 0 : ps.volume}
                        onChange={(e) => setVolume(parseFloat(e.target.value), false)}
                        className="w-20 h-1 appearance-none bg-white/25 rounded-full cursor-pointer
                          [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3
                          [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full
                          [&::-webkit-slider-thumb]:bg-white"
                      />
                    </div>

                    {item && (
                      <div className="flex items-center gap-1.5 ml-2">
                        <FavoriteButton itemId={item.id} size="sm" />
                        <AddToPlaylistButton items={item} size="sm" />
                        <button
                          onClick={async () => {
                            if (!item || isDownloading) return;
                            await downloadSingleItem(item);
                            setDownloadSuccess(true);
                            setTimeout(() => setDownloadSuccess(false), 4000);
                          }}
                          title={
                            isLocalPlayback
                              ? "Stored locally on your device"
                              : isDownloading
                              ? "Downloading to device…"
                              : downloadSuccess
                              ? "Download started!"
                              : "Download media"
                          }
                          className={`p-1.5 rounded-lg border transition-colors ${
                            isLocalPlayback
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                              : isDownloading
                              ? "border-accent/40 bg-accent/10 text-accent"
                              : downloadSuccess
                              ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                              : "border-white/10 hover:bg-white/10 text-white/70 hover:text-white"
                          }`}
                        >
                          {isDownloading ? (
                            <Loader2 size={16} className="animate-spin" />
                          ) : isLocalPlayback || downloadSuccess ? (
                            <Check size={16} />
                          ) : (
                            <Download size={16} />
                          )}
                        </button>
                      </div>
                    )}

                    <button
                      onClick={openCastModal}
                      title={castStatus.connected ? `Casting to ${castDevice?.name || "device"}` : "Cast to Chromecast / Google TV"}
                      className={`p-1.5 rounded-lg border transition-colors ml-1 ${
                        castStatus.connected
                          ? "border-accent bg-accent/20 text-accent font-semibold"
                          : "border-white/10 hover:bg-white/10 text-white/70 hover:text-white"
                      }`}
                    >
                      <Cast size={16} />
                    </button>

                    {useHtml5Video && (
                      <button
                        onClick={() => {
                          if (hlsRef.current) {
                            hlsRef.current.destroy();
                            hlsRef.current = null;
                          }
                          setStreamUrl(null);
                          void startVlcPlayback();
                        }}
                        title="Switch to Native VLC Player (Fixes audio-only or video codec issues)"
                        className="p-1.5 rounded-lg border border-white/10 hover:bg-white/10 text-white/70 hover:text-white transition-colors ml-1"
                      >
                        <ShieldCheck size={16} className="text-accent" />
                      </button>
                    )}

                    <button
                      onClick={toggleFullscreen}
                      className="text-white/70 hover:text-white transition-colors ml-2"
                    >
                      {ps.fullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
                    </button>
                  </div>
              </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Up Next / Auto-Advance Card Overlay */}
      <AnimatePresence>
        {showUpNext && nextEpisode && (
          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            transition={{ duration: 0.25 }}
            className="absolute bottom-24 right-8 z-50 w-80 bg-panel/95 backdrop-blur-md border border-accent/40 rounded-2xl shadow-2xl p-4 overflow-hidden select-none font-body pointer-events-auto"
          >
            {/* Header with Countdown */}
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-[11px] uppercase font-bold tracking-wider text-accent flex items-center gap-1.5">
                <span>Up Next in {upNextCountdown}s</span>
              </span>
              <button
                onClick={() => {
                  setShowUpNext(false);
                  hasDismissedUpNextRef.current = true;
                }}
                className="p-1 rounded-md text-subtle hover:text-white hover:bg-surface/50 transition-colors cursor-pointer"
                title="Dismiss"
              >
                <X size={15} />
              </button>
            </div>

            {/* Next Episode Details */}
            <div className="flex items-center gap-3 mb-3.5">
              <div className="w-16 h-12 rounded-lg bg-surface/60 overflow-hidden flex-shrink-0 relative border border-border/60">
                {nextEpisode.posterUrl ? (
                  <img
                    src={nextEpisode.posterUrl}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-subtle">
                    <Play size={16} />
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-accent uppercase">
                  {nextEpisode.season !== undefined && nextEpisode.episode !== undefined
                    ? `S${String(nextEpisode.season).padStart(2, "0")}E${String(nextEpisode.episode).padStart(2, "0")}`
                    : "Next Item"}
                </div>
                <div className="text-xs font-medium text-white truncate">
                  {nextEpisode.episodeTitle ?? nextEpisode.title}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => playNextItem(nextEpisode)}
                className="flex-1 btn-primary text-xs py-2 px-3 flex items-center justify-center gap-1.5 font-bold shadow-lg cursor-pointer"
              >
                <Play size={14} fill="currentColor" /> Play Now
              </button>
              <button
                onClick={() => {
                  setShowUpNext(false);
                  hasDismissedUpNextRef.current = true;
                }}
                className="btn-secondary text-xs py-2 px-3 text-subtle hover:text-white cursor-pointer"
              >
                Dismiss
              </button>
            </div>

            {/* Countdown progress bar */}
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-surface">
              <div
                className="h-full bg-accent transition-all duration-1000 ease-linear"
                style={{ width: `${(upNextCountdown / 10) * 100}%` }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Cast Status Pill */}
      {castStatus.connected && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-40 bg-black/85 backdrop-blur-md border border-accent/40 rounded-full py-1 px-3.5 flex items-center gap-2 shadow-2xl pointer-events-auto">
          <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span className="text-xs font-medium text-white flex items-center gap-1.5 font-body">
            <Cast size={13} className="text-accent" />
            <span>Casting to {castDevice?.name || "Chromecast"}</span>
          </span>
          <button
            onClick={() => setShowCastModal(true)}
            className="text-[11px] text-accent hover:underline font-semibold ml-1 cursor-pointer"
          >
            Manage
          </button>
        </div>
      )}

      {/* Cast Device Connection & Control Modal */}
      <CastModal
        isOpen={showCastModal}
        onClose={() => setShowCastModal(false)}
        mediaToCast={mediaToCast}
      />
    </div>
  );
}
