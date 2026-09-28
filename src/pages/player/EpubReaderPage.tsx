import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  Type,
  Loader2,
  Headphones,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  X,
  Gauge,
  Link,
  Unlink,
  Check,
  Disc,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../../store/appStore";
import { useAppStore } from "../../store/appStore";
import { getDownloadedFilePath } from "../../lib/downloadManager";
import {
  findMatchingAudiobook,
  resolveAudiobookStreamUrl,
  isAudiobookItem,
} from "../../lib/whispersync";
import ePub from "epubjs";

interface EpubRendition {
  display(cfi?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  on(event: string, cb: (...args: any[]) => void): void;
  themes: {
    fontSize(s: string): void;
    select(name: string): void;
    register(name: string, styles: Record<string, unknown>): void;
  };
  destroy(): void;
}

interface EpubBook {
  renderTo(el: Element, options?: Record<string, unknown>): EpubRendition;
  destroy(): void;
  on(event: string, callback: (...args: any[]) => void): void;
  ready: Promise<void>;
  locations: {
    generate(chars?: number): Promise<string[]>;
    percentageFromCfi(cfi: string): number;
    cfiFromPercentage(percentage: number): string;
  };
}

type ReaderSettings = {
  fontSize: number;
  theme: "dark" | "sepia" | "light";
};

interface EpubLocation {
  start: { cfi: string; percentage?: number };
}

function formatAudioTime(seconds: number): string {
  if (!seconds || isNaN(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const remSec = s % 60;
  if (m < 60) {
    return `${m}:${remSec.toString().padStart(2, "0")}`;
  }
  const h = Math.floor(m / 60);
  const remMin = m % 60;
  return `${h}:${remMin.toString().padStart(2, "0")}:${remSec.toString().padStart(2, "0")}`;
}

export function EpubReaderPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { item, startPercentage } = (location.state ?? {}) as {
    item: MediaItem;
    startPercentage?: number;
  };
  const {
    rcloneConfigPath,
    libraries,
    updateWatchProgress,
    watchProgress,
    mediaItems,
    whispersyncPairs,
    setWhispersyncPair,
    removeWhispersyncPair,
  } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<EpubRendition | null>(null);
  const bookRef = useRef<EpubBook | null>(null);

  const [settings, setSettings] = useState<ReaderSettings>({ fontSize: 16, theme: "dark" });
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentCfi, setCurrentCfi] = useState<string | null>(null);
  const [currentPercentage, setCurrentPercentage] = useState<number>(0);
  const currentCfiRef = useRef<string | null>(null);
  const currentPercentageRef = useRef<number>(0);
  const lastSavedAudioTimeRef = useRef<number>(0);
  const sessionId = useRef(`epub-${Date.now()}`);

  // ── Whispersync & Immersion Reading State ─────────────────────────────────
  const allMediaItems = useMemo(() => Object.values(mediaItems), [mediaItems]);
  const matchingAudiobook = useMemo(
    () => findMatchingAudiobook(item, allMediaItems, whispersyncPairs),
    [item, allMediaItems, whispersyncPairs]
  );

  const [isImmersionOpen, setIsImmersionOpen] = useState(true);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioSpeed, setAudioSpeed] = useState(1.0);
  const [audioVolume, setAudioVolume] = useState(1.0);
  const [audioMuted, setAudioMuted] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [showPairModal, setShowPairModal] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const syncNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerSyncNotice = (msg: string) => {
    if (syncNoticeTimer.current) clearTimeout(syncNoticeTimer.current);
    setSyncNotice(msg);
    syncNoticeTimer.current = setTimeout(() => setSyncNotice(null), 3500);
  };

  // Resolve audiobook stream when companion audiobook exists
  useEffect(() => {
    if (!matchingAudiobook) {
      setAudioUrl(null);
      return;
    }

    let mounted = true;
    setAudioLoading(true);

    resolveAudiobookStreamUrl(matchingAudiobook, rcloneConfigPath, libraries)
      .then((url) => {
        if (!mounted) return;
        setAudioUrl(url);
        setAudioLoading(false);
      })
      .catch((err) => {
        if (!mounted) return;
        console.warn("Failed resolving companion audiobook stream:", err);
        setAudioLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [matchingAudiobook?.id, rcloneConfigPath, libraries]);

  // Sync initial audio start position
  useEffect(() => {
    if (!matchingAudiobook || !audioRef.current) return;
    const existing = watchProgress[matchingAudiobook.id];
    const audioDur = matchingAudiobook.duration || existing?.duration || 0;

    if (startPercentage !== undefined && audioDur > 0) {
      const targetSec = Math.round(startPercentage * audioDur);
      audioRef.current.currentTime = targetSec;
      setAudioCurrentTime(targetSec);
    } else if (existing?.position && existing.position > 0) {
      audioRef.current.currentTime = existing.position;
      setAudioCurrentTime(existing.position);
    }
  }, [matchingAudiobook?.id, startPercentage, audioUrl]);

  // Audio Playback Controls
  const toggleAudioPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().then(() => setAudioPlaying(true)).catch((e) => console.warn("Audio play prevented:", e));
    } else {
      audio.pause();
      setAudioPlaying(false);
    }
  }, []);

  const skipAudio = useCallback((deltaSec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + deltaSec));
    audio.currentTime = next;
    setAudioCurrentTime(next);
  }, []);

  const seekAudio = useCallback((targetSec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = targetSec;
    setAudioCurrentTime(targetSec);
  }, []);

  const changeAudioSpeed = useCallback((speed: number) => {
    setAudioSpeed(speed);
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
    setShowSpeedMenu(false);
  }, []);

  // Synchronize EPUB Reader Page to Current Audiobook Playback Position
  const syncPageToAudio = useCallback(() => {
    if (!bookRef.current || !renditionRef.current) return;
    const dur = audioDuration || matchingAudiobook?.duration || 0;
    if (dur <= 0) return;

    const audioPct = audioCurrentTime / dur;
    try {
      const locations = bookRef.current.locations;
      if (locations && typeof locations.cfiFromPercentage === "function") {
        const targetCfi = locations.cfiFromPercentage(audioPct);
        if (targetCfi) {
          renditionRef.current.display(targetCfi);
          triggerSyncNotice(`Synced reader to audio (${formatAudioTime(audioCurrentTime)})`);
          return;
        }
      }
    } catch (e) {
      console.warn("CFI from percentage calculation failed:", e);
    }

    triggerSyncNotice(`Audio at ${formatAudioTime(audioCurrentTime)} (${Math.round(audioPct * 100)}%)`);
  }, [audioCurrentTime, audioDuration, matchingAudiobook?.duration]);

  // Synchronize Audiobook Playback to Current EPUB Reader Page
  const syncAudioToPage = useCallback(() => {
    const audio = audioRef.current;
    const dur = audioDuration || matchingAudiobook?.duration || 0;
    if (!audio || dur <= 0 || currentPercentage <= 0) return;

    const targetSec = Math.round(currentPercentage * dur);
    audio.currentTime = targetSec;
    setAudioCurrentTime(targetSec);
    triggerSyncNotice(`Synced audio to reading progress (${Math.round(currentPercentage * 100)}%)`);
  }, [audioDuration, matchingAudiobook?.duration, currentPercentage]);

  // Download EPUB file and initialize ePub with ArrayBuffer in memory
  useEffect(() => {
    if (!item) return;

    let mounted = true;

    (async () => {
      try {
        let localPath = await getDownloadedFilePath(item);
        if (!localPath) {
          localPath = await invoke<string>("download_book_to_temp", {
            configPath: rcloneConfigPath,
            remotePath: item.remotePath,
            sessionId: sessionId.current,
          });
        }
        if (!mounted) return;
        setDownloading(false);

        const buffer = await invoke<ArrayBuffer>("read_binary_file", { filePath: localPath });

        if (!mounted || !containerRef.current) return;

        const book = ePub(buffer) as EpubBook;
        bookRef.current = book;

        const rendition = book.renderTo(containerRef.current, {
          width: "100%",
          height: "100%",
          spread: "none",
        });

        renditionRef.current = rendition;

        // Register themes
        rendition.themes.register("dark", {
          body: { background: "#080A0F", color: "#C8D0DC" },
          p: { "line-height": "1.8" },
        });
        rendition.themes.register("sepia", {
          body: { background: "#F4ECD8", color: "#3B2D1A" },
        });
        rendition.themes.register("light", {
          body: { background: "#FFFFFF", color: "#1A1A2E" },
        });
        rendition.themes.select(settings.theme);
        rendition.themes.fontSize(`${settings.fontSize}px`);

        const existing = watchProgress[item.id];

        // 1. Immediately display the book (at saved CFI or start of book)
        try {
          if (existing?.cfi) {
            await rendition.display(existing.cfi);
          } else {
            await rendition.display();
          }
        } catch (dispErr) {
          console.warn("Failed to display target CFI, falling back to beginning:", dispErr);
          try {
            await rendition.display();
          } catch (innerErr) {
            console.error("Failed to display EPUB start:", innerErr);
          }
        }
        setLoading(false);

        // 2. Non-blocking background generation of location CFI map
        book.ready.then(() => {
          book.locations.generate(1600).then(() => {
            if (mounted && startPercentage !== undefined && startPercentage > 0 && !existing?.cfi) {
              try {
                const targetCfi = book.locations.cfiFromPercentage(startPercentage);
                if (targetCfi) rendition.display(targetCfi);
              } catch (e) {
                console.warn("Failed jumping to startPercentage:", e);
              }
            }
          }).catch((err) => {
            console.warn("Background locations.generate error (non-fatal):", err);
          });
        }).catch(() => {});

        rendition.on("relocated", (loc: EpubLocation) => {
          if (loc?.start?.cfi && item) {
            const cfi = loc.start.cfi;
            currentCfiRef.current = cfi;

            let pct = loc.start.percentage ?? 0;
            if ((!pct || pct <= 0) && bookRef.current?.locations) {
              try {
                pct = bookRef.current.locations.percentageFromCfi(cfi) || 0;
              } catch {}
            }
            currentPercentageRef.current = pct;
            setCurrentCfi(cfi);
            setCurrentPercentage(pct);

            updateWatchProgress({
              itemId: item.id,
              position: 0,
              duration: 0,
              cfi,
              percentage: pct,
              completed: pct >= 0.95,
              lastWatchedAt: Date.now(),
            });
          }
        });
      } catch (e) {
        if (!mounted) return;
        console.error("EPUB load error:", e);
        setError(`Failed to load EPUB: ${e instanceof Error ? e.message : String(e)}`);
        setDownloading(false);
        setLoading(false);
      }
    })();

    return () => {
      mounted = false;
      if (renditionRef.current) {
        try {
          renditionRef.current.destroy();
        } catch {}
      }
      invoke("cleanup_book_temp", { sessionId: sessionId.current }).catch(() => {});
    };
  }, [item?.id]);

  // Save audiobook progress periodically (throttled to avoid re-render loops)
  useEffect(() => {
    if (!matchingAudiobook || !audioCurrentTime) return;
    const dur = audioDuration || matchingAudiobook.duration || 0;
    if (Math.abs(audioCurrentTime - lastSavedAudioTimeRef.current) >= 5) {
      lastSavedAudioTimeRef.current = audioCurrentTime;
      const pct = dur > 0 ? audioCurrentTime / dur : currentPercentageRef.current;
      updateWatchProgress({
        itemId: matchingAudiobook.id,
        position: audioCurrentTime,
        duration: dur,
        percentage: pct,
        completed: pct >= 0.95,
        lastWatchedAt: Date.now(),
      });
    }
  }, [matchingAudiobook?.id, audioCurrentTime, audioDuration, updateWatchProgress]);

  const changeFontSize = (delta: number) => {
    const next = Math.max(12, Math.min(28, settings.fontSize + delta));
    setSettings((s) => ({ ...s, fontSize: next }));
    renditionRef.current?.themes.fontSize(`${next}px`);
  };

  const changeTheme = (theme: ReaderSettings["theme"]) => {
    setSettings((s) => ({ ...s, theme }));
    renditionRef.current?.themes.select(theme);
  };

  const bgStyle =
    settings.theme === "dark"
      ? "bg-bg text-text"
      : settings.theme === "sepia"
      ? "bg-[#F4ECD8] text-[#3B2D1A]"
      : "bg-white text-black";

  if (!item) {
    return (
      <div className="fixed inset-0 bg-black flex items-center justify-center">
        <p className="text-white font-body">No book selected.</p>
      </div>
    );
  }

  // Audiobooks available for manual pairing
  const availableAudiobooks = allMediaItems.filter(isAudiobookItem);

  return (
    <div className={`fixed inset-0 flex flex-col select-none transition-colors duration-300 ${bgStyle}`}>
      {/* Hidden Companion Audio Element */}
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          preload="auto"
          onTimeUpdate={() => {
            if (audioRef.current) {
              setAudioCurrentTime(audioRef.current.currentTime);
            }
          }}
          onLoadedMetadata={() => {
            if (audioRef.current) {
              setAudioDuration(audioRef.current.duration);
            }
          }}
          onEnded={() => {
            setAudioPlaying(false);
            if (matchingAudiobook) {
              const dur = audioDuration || matchingAudiobook.duration || 0;
              updateWatchProgress({
                itemId: matchingAudiobook.id,
                position: dur,
                duration: dur,
                percentage: 1.0,
                completed: true,
                lastWatchedAt: Date.now(),
              });
            }
          }}
          onPlay={() => setAudioPlaying(true)}
          onPause={() => {
            setAudioPlaying(false);
            if (matchingAudiobook && audioRef.current) {
              const pos = audioRef.current.currentTime;
              const dur = audioDuration || matchingAudiobook.duration || 0;
              updateWatchProgress({
                itemId: matchingAudiobook.id,
                position: pos,
                duration: dur,
                percentage: dur > 0 ? pos / dur : currentPercentageRef.current,
                completed: dur > 0 && pos >= dur * 0.95,
                lastWatchedAt: Date.now(),
              });
            }
          }}
        />
      )}

      {/* Top Navigation */}
      <div className="h-16 border-b border-white/10 flex items-center justify-between px-6 z-20">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-white/10 text-white/80 hover:text-white transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-heading font-semibold text-sm truncate max-w-md">{item.title}</h1>
              {matchingAudiobook && (
                <span className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/20 text-accent font-bold">
                  <Headphones size={11} /> Whispersync
                </span>
              )}
            </div>
            {item.author && <p className="text-xs text-subtle font-body">{item.author}</p>}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {matchingAudiobook ? (
            <button
              onClick={() => setIsImmersionOpen(!isImmersionOpen)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                isImmersionOpen
                  ? "bg-accent text-white border-accent shadow-sm"
                  : "bg-white/5 hover:bg-white/10 text-white/80 border-white/10"
              }`}
              title="Toggle Immersion Reading audio companion"
            >
              <Headphones size={15} />
              <span>Immersion Reading</span>
            </button>
          ) : (
            <button
              onClick={() => setShowPairModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/70 hover:text-white text-xs font-medium border border-white/10 transition-colors"
              title="Pair with an audiobook from your library"
            >
              <Link size={14} />
              <span>Pair Audiobook</span>
            </button>
          )}

          <button
            onClick={() => setShowSettings(!showSettings)}
            className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/80 transition-colors"
          >
            <Type size={18} />
          </button>
        </div>
      </div>

      {/* Sync Toast Notification */}
      <AnimatePresence>
        {syncNotice && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="absolute top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-accent/90 text-white text-xs font-semibold shadow-xl flex items-center gap-2 backdrop-blur-md"
          >
            <Check size={14} />
            <span>{syncNotice}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Settings Modal */}
      <AnimatePresence>
        {showSettings && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="absolute right-6 top-20 w-64 bg-card border border-white/15 rounded-xl shadow-2xl p-4 z-30 flex flex-col gap-4"
          >
            <div>
              <p className="text-xs font-mono uppercase tracking-wider text-white/40 mb-2">Font Size</p>
              <div className="flex items-center justify-between bg-white/5 rounded-lg p-2">
                <button onClick={() => changeFontSize(-2)} className="px-3 py-1 bg-white/10 rounded font-semibold text-white">-</button>
                <span className="text-sm font-mono text-white">{settings.fontSize}px</span>
                <button onClick={() => changeFontSize(2)} className="px-3 py-1 bg-white/10 rounded font-semibold text-white">+</button>
              </div>
            </div>

            <div>
              <p className="text-xs font-mono uppercase tracking-wider text-white/40 mb-2">Theme</p>
              <div className="grid grid-cols-3 gap-2">
                {(["dark", "sepia", "light"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => changeTheme(t)}
                    className={`py-2 text-xs font-medium rounded-lg capitalize border transition-all ${
                      settings.theme === t ? "border-accent text-accent font-bold" : "border-white/10 text-white/70"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Manual Audiobook Pairing Modal */}
      <AnimatePresence>
        {showPairModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="w-full max-w-md bg-card border border-white/15 rounded-2xl p-6 shadow-2xl flex flex-col gap-4 text-white"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <Headphones className="text-accent" size={20} />
                  <h3 className="font-heading font-semibold text-base">Pair Audiobook</h3>
                </div>
                <button onClick={() => setShowPairModal(false)} className="p-1 text-white/60 hover:text-white">
                  <X size={18} />
                </button>
              </div>

              <p className="text-xs text-subtle font-body">
                Select an audiobook from your library to link with <span className="font-semibold text-white">"{item.title}"</span> for synchronized Immersion Reading.
              </p>

              <div className="max-h-64 overflow-y-auto flex flex-col gap-2 pr-1">
                {availableAudiobooks.length === 0 ? (
                  <p className="text-xs text-subtle py-4 text-center">No audiobooks found in your library.</p>
                ) : (
                  availableAudiobooks.map((ab) => (
                    <button
                      key={ab.id}
                      onClick={() => {
                        setWhispersyncPair(item.id, ab.id);
                        setShowPairModal(false);
                        setIsImmersionOpen(true);
                        triggerSyncNotice(`Paired with "${ab.title}"`);
                      }}
                      className="flex items-center justify-between p-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 hover:border-accent text-left transition-all"
                    >
                      <div className="min-w-0 pr-2">
                        <p className="text-xs font-semibold truncate text-white">{ab.title}</p>
                        {ab.author && <p className="text-[11px] text-subtle truncate">{ab.author}</p>}
                      </div>
                      <Link size={14} className="text-accent shrink-0" />
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main EPUB Reader View */}
      <div className="flex-1 relative flex items-center justify-center overflow-hidden">
        {downloading && (
          <div className="flex flex-col items-center gap-3">
            <Loader2 size={32} className="text-accent animate-spin" />
            <p className="text-xs font-body text-subtle">Downloading EPUB from remote…</p>
          </div>
        )}

        {error && (
          <div className="flex flex-col items-center gap-3 px-8 text-center">
            <p className="text-danger font-body text-sm">{error}</p>
            <button onClick={() => navigate(-1)} className="btn-secondary text-xs mt-2">Go Back</button>
          </div>
        )}

        {/* EPUB DOM Container */}
        <div ref={containerRef} className="w-full h-full p-8 max-w-4xl mx-auto" />

        {/* Page Nav Arrows */}
        {!loading && !downloading && !error && (
          <>
            <button
              onClick={() => renditionRef.current?.prev()}
              className="absolute left-4 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 hover:bg-black/70 text-white transition-colors"
            >
              <ChevronLeft size={24} />
            </button>
            <button
              onClick={() => renditionRef.current?.next()}
              className="absolute right-4 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/40 hover:bg-black/70 text-white transition-colors"
            >
              <ChevronRight size={24} />
            </button>
          </>
        )}
      </div>

      {/* ── Whispersync Immersion Reading Companion Bar ─────────────────────── */}
      <AnimatePresence>
        {matchingAudiobook && isImmersionOpen && (
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
            className="border-t border-white/10 bg-surface/95 backdrop-blur-md px-6 py-3 z-30 flex flex-col gap-2 shadow-2xl text-white"
          >
            {/* Companion Header */}
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <Disc className="text-accent animate-spin-slow shrink-0" size={16} />
                <div className="min-w-0">
                  <p className="font-semibold truncate text-white">{matchingAudiobook.title}</p>
                  <p className="text-[11px] text-subtle truncate">
                    {matchingAudiobook.author || "Audiobook Companion"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <button
                  onClick={syncPageToAudio}
                  className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-white/90 hover:text-white font-medium text-[11px] transition-colors"
                  title="Jump book page to current audio timestamp"
                >
                  Sync Page to Audio
                </button>
                <button
                  onClick={syncAudioToPage}
                  className="px-2.5 py-1 rounded bg-accent/20 hover:bg-accent/30 text-accent font-medium text-[11px] transition-colors"
                  title="Jump audio to current book reading page"
                >
                  Sync Audio to Page
                </button>
                <button
                  onClick={() => setIsImmersionOpen(false)}
                  className="p-1 rounded text-white/50 hover:text-white transition-colors"
                  title="Minimize Immersion Bar"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* Scrubber & Controls */}
            <div className="flex items-center gap-4">
              <span className="text-[11px] font-mono text-subtle w-12 text-right">
                {formatAudioTime(audioCurrentTime)}
              </span>

              <input
                type="range"
                min={0}
                max={audioDuration || matchingAudiobook.duration || 100}
                value={audioCurrentTime}
                onChange={(e) => seekAudio(Number(e.target.value))}
                className="flex-1 accent-accent h-1.5 bg-white/10 rounded-lg cursor-pointer transition-all"
              />

              <span className="text-[11px] font-mono text-subtle w-12">
                {formatAudioTime(audioDuration || matchingAudiobook.duration || 0)}
              </span>

              {/* Playback Buttons */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => skipAudio(-15)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-white/80 transition-colors"
                  title="Rewind 15s"
                >
                  <RotateCcw size={16} />
                </button>

                <button
                  onClick={toggleAudioPlay}
                  disabled={audioLoading}
                  className="p-2.5 rounded-full bg-accent hover:bg-accent/90 text-white shadow-lg transition-transform active:scale-95 disabled:opacity-50"
                  title={audioPlaying ? "Pause Audio" : "Play Audio"}
                >
                  {audioLoading ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : audioPlaying ? (
                    <Pause size={16} />
                  ) : (
                    <Play size={16} className="translate-x-0.5" />
                  )}
                </button>

                <button
                  onClick={() => skipAudio(30)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-white/80 transition-colors"
                  title="Forward 30s"
                >
                  <RotateCw size={16} />
                </button>

                {/* Speed Selector */}
                <div className="relative">
                  <button
                    onClick={() => setShowSpeedMenu(!showSpeedMenu)}
                    className="flex items-center gap-0.5 px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-white/80 font-mono text-[11px]"
                  >
                    <span>{audioSpeed}x</span>
                  </button>
                  {showSpeedMenu && (
                    <div className="absolute bottom-9 right-0 bg-card border border-white/15 rounded-xl shadow-xl p-1.5 flex flex-col gap-1 z-40">
                      {[0.75, 1.0, 1.25, 1.5, 1.75, 2.0].map((s) => (
                        <button
                          key={s}
                          onClick={() => changeAudioSpeed(s)}
                          className={`px-3 py-1 rounded text-xs font-mono text-left ${
                            audioSpeed === s ? "bg-accent text-white font-bold" : "hover:bg-white/10 text-white/70"
                          }`}
                        >
                          {s}x
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Volume Toggle */}
                <button
                  onClick={() => {
                    const next = !audioMuted;
                    setAudioMuted(next);
                    if (audioRef.current) audioRef.current.muted = next;
                  }}
                  className="p-1.5 rounded-full hover:bg-white/10 text-white/80 transition-colors"
                >
                  {audioMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
