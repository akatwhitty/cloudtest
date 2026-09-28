import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  Type,
  BookOpen,
  Loader2,
  Headphones,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../../store/appStore";
import { useAppStore } from "../../store/appStore";
import { getDownloadedFilePath } from "../../lib/downloadManager";
import {
  findMatchingAudiobook,
  getCachedBookLocations,
  saveCachedBookLocations,
  resolveAudiobookStreamUrl,
  getCachedAlignment,
  buildChapterAlignment,
  type WhispersyncAlignment,
  type AudioChapter,
  type EpubChapterInfo,
} from "../../lib/whispersync";
import { CompanionAudioBar } from "../../components/audiobooks/CompanionAudioBar";
import { PairAudiobookModal } from "../../components/audiobooks/PairAudiobookModal";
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
  loaded: {
    navigation: Promise<{
      toc: Array<{
        id: string;
        href: string;
        label: string;
        subitems?: Array<{ id: string; href: string; label: string }>;
      }>;
    }>;
  };
  spine: {
    get(target?: string | number): {
      idref: string;
      index: number;
      href: string;
      cfiBase: string;
    };
    items?: Array<{
      idref: string;
      index: number;
      href: string;
      cfiBase: string;
    }>;
  };
  locations: {
    generate(chars?: number): Promise<string[]>;
    save(): string;
    load(json: string): void;
    percentageFromCfi(cfi: string): number;
    cfiFromPercentage(percentage: number): string;
  };
}

type ReaderSettings = {
  fontSize: number;
  theme: "dark" | "sepia" | "light";
};

interface EpubLocation {
  start: { cfi: string };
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
  } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<EpubRendition | null>(null);
  const bookRef = useRef<EpubBook | null>(null);
  const currentCfiRef = useRef<string | null>(null);
  const currentPercentageRef = useRef<number>(0);
  const epubChaptersRef = useRef<EpubChapterInfo[]>([]);

  const [settings, setSettings] = useState<ReaderSettings>({ fontSize: 16, theme: "dark" });
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Companion audiobook state
  const allMediaItems = useMemo(() => Object.values(mediaItems), [mediaItems]);
  const companionAudiobook = useMemo(
    () => (item ? findMatchingAudiobook(item, allMediaItems, whispersyncPairs) : undefined),
    [item, allMediaItems, whispersyncPairs]
  );
  const [showCompanionAudio, setShowCompanionAudio] = useState(true);
  const [showPairModal, setShowPairModal] = useState(false);

  // Alignment scan state
  const [alignment, setAlignment] = useState<WhispersyncAlignment | null>(null);
  const [isScanningAlignment, setIsScanningAlignment] = useState(false);

  const sessionId = useRef(`epub-${Date.now()}`);

  // 1. Download EPUB file and initialize ePub with ArrayBuffer in memory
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

        const book = ePub(buffer) as unknown as EpubBook;
        bookRef.current = book;

        // Parse Table of Contents when navigation is ready
        book.loaded.navigation
          .then((nav) => {
            if (!nav?.toc) return;
            const chapters: EpubChapterInfo[] = [];

            const extractItems = (items: typeof nav.toc) => {
              for (const it of items) {
                if (!it.label?.trim()) continue;
                const section = book.spine?.get(it.href);
                const cfi = section?.cfiBase;
                chapters.push({
                  id: it.id,
                  title: it.label.trim(),
                  href: it.href,
                  cfi,
                });
                if (it.subitems && it.subitems.length > 0) {
                  extractItems(it.subitems);
                }
              }
            };

            extractItems(nav.toc);
            epubChaptersRef.current = chapters;
          })
          .catch(() => {});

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
        currentCfiRef.current = existing?.cfi || null;
        currentPercentageRef.current = existing?.percentage || 0;

        // Always display saved CFI or beginning of the book immediately!
        await rendition.display(existing?.cfi || undefined);
        setLoading(false);

        // Check if locations are already cached
        const cachedLoc = getCachedBookLocations(item.id);
        if (cachedLoc) {
          try {
            book.locations.load(cachedLoc);
            // If requested a start percentage (e.g. from Read Along), navigate immediately
            if (startPercentage !== undefined && startPercentage > 0) {
              const targetCfi = book.locations.cfiFromPercentage(startPercentage);
              if (targetCfi) {
                await rendition.display(targetCfi);
              }
            }
          } catch (e) {
            console.warn("Failed loading cached locations:", e);
          }
        } else {
          // Asynchronously index locations in background without blocking UI
          setTimeout(() => {
            if (!mounted) return;
            book.ready
              .then(() => book.locations.generate(2048))
              .then(() => {
                if (!mounted) return;
                try {
                  const saved = book.locations.save();
                  saveCachedBookLocations(item.id, saved);
                  if (startPercentage !== undefined && startPercentage > 0) {
                    const targetCfi = book.locations.cfiFromPercentage(startPercentage);
                    if (targetCfi && renditionRef.current) {
                      renditionRef.current.display(targetCfi);
                    }
                  }
                } catch {}
              })
              .catch(() => {});
          }, 1000);
        }

        rendition.on("relocated", (loc: EpubLocation) => {
          if (loc?.start?.cfi && item) {
            const cfi = loc.start.cfi;
            currentCfiRef.current = cfi;

            let pct = currentPercentageRef.current;
            if (bookRef.current?.locations) {
              try {
                const calculated = bookRef.current.locations.percentageFromCfi(cfi);
                if (!isNaN(calculated) && calculated >= 0) {
                  pct = calculated;
                  currentPercentageRef.current = pct;
                }
              } catch {}
            }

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

  // 2. Alignment Scanner: probes audiobook chapters and aligns with EPUB TOC
  const runAlignmentScan = useCallback(async () => {
    if (!item || !companionAudiobook) return;
    setIsScanningAlignment(true);

    try {
      const audioUrl = await resolveAudiobookStreamUrl(companionAudiobook, rcloneConfigPath, libraries);
      let audioChapters: AudioChapter[] = [];

      try {
        audioChapters = await invoke<AudioChapter[]>("get_audio_chapters", { fileUrl: audioUrl });
      } catch (err) {
        console.warn("Failed probing audio chapters:", err);
      }

      // Populate percentage for EPUB chapters if locations exist
      const epubChs: EpubChapterInfo[] = epubChaptersRef.current.map((ech, idx) => {
        let pct = ech.percentage;
        if ((pct === undefined || pct <= 0) && ech.cfi && bookRef.current?.locations) {
          try {
            pct = bookRef.current.locations.percentageFromCfi(ech.cfi);
          } catch {}
        }
        if (pct === undefined || pct <= 0) {
          pct = idx / Math.max(1, epubChaptersRef.current.length);
        }
        return { ...ech, percentage: pct };
      });

      const totalDur = companionAudiobook.duration || 0;
      const aligned = buildChapterAlignment(
        item.id,
        companionAudiobook.id,
        audioChapters,
        epubChs,
        totalDur
      );

      setAlignment(aligned);
    } catch (e) {
      console.error("Alignment scan error:", e);
    } finally {
      setIsScanningAlignment(false);
    }
  }, [item?.id, companionAudiobook?.id, rcloneConfigPath, libraries]);

  // Load cached alignment or initiate background scan
  useEffect(() => {
    if (!item || !companionAudiobook) {
      setAlignment(null);
      return;
    }
    const cached = getCachedAlignment(item.id, companionAudiobook.id);
    if (cached) {
      setAlignment(cached);
    } else {
      const timer = setTimeout(() => {
        runAlignmentScan();
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [item?.id, companionAudiobook?.id, runAlignmentScan]);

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

  return (
    <div className={`fixed inset-0 flex flex-col select-none transition-colors duration-300 ${bgStyle}`}>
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
            <h1 className="font-heading font-semibold text-sm truncate max-w-md">{item.title}</h1>
            {item.author && <p className="text-xs text-subtle font-body">{item.author}</p>}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {companionAudiobook ? (
            <button
              onClick={() => setShowCompanionAudio(!showCompanionAudio)}
              title={
                showCompanionAudio
                  ? "Hide companion audio player"
                  : `Show companion audiobook ("${companionAudiobook.title}")`
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-all ${
                showCompanionAudio
                  ? "bg-accent/20 border-accent/40 text-accent shadow-sm"
                  : "bg-white/5 border-white/10 text-white/70 hover:text-white"
              }`}
            >
              <Headphones size={15} />
              <span className="hidden sm:inline">Immersion Audio</span>
            </button>
          ) : (
            <button
              onClick={() => setShowPairModal(true)}
              title="Pair an audiobook from your library for Immersion Reading"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/60 hover:text-white text-xs font-medium transition-all"
            >
              <Headphones size={14} />
              <span className="hidden sm:inline">Pair Audio</span>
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
                <button onClick={() => changeFontSize(-2)} className="px-3 py-1 bg-white/10 rounded font-semibold">-</button>
                <span className="text-sm font-mono">{settings.fontSize}px</span>
                <button onClick={() => changeFontSize(2)} className="px-3 py-1 bg-white/10 rounded font-semibold">+</button>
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

      {/* Companion Audiobook Immersion Bar with Chapter Alignment */}
      {companionAudiobook && showCompanionAudio && !downloading && !error && (
        <CompanionAudioBar
          audiobook={companionAudiobook}
          initialPercentage={startPercentage ?? currentPercentageRef.current}
          alignment={alignment}
          onReScanAlignment={runAlignmentScan}
          isScanningAlignment={isScanningAlignment}
          onSyncPageToAudio={(pct, targetCfi) => {
            if (!renditionRef.current) return;
            if (targetCfi) {
              renditionRef.current.display(targetCfi);
              return;
            }
            try {
              const cfi = bookRef.current?.locations?.cfiFromPercentage(pct);
              if (cfi) renditionRef.current.display(cfi);
            } catch (e) {
              console.warn("Failed jumping to CFI from percentage:", e);
            }
          }}
          getCurrentReaderPercentage={() => currentPercentageRef.current}
          onClose={() => setShowCompanionAudio(false)}
          onOpenPairModal={() => setShowPairModal(true)}
        />
      )}

      {/* Manual Audiobook Pairing Modal */}
      <PairAudiobookModal
        ebook={item}
        currentPair={companionAudiobook}
        isOpen={showPairModal}
        onClose={() => setShowPairModal(false)}
      />
    </div>
  );
}
