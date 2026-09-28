import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, ChevronRight, ArrowLeft, Type, BookOpen, Loader2 } from "lucide-react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import type { MediaItem } from "../../store/appStore";
import { useAppStore } from "../../store/appStore";
import { getDownloadedFilePath } from "../../lib/downloadManager";
import ePub from "epubjs";

interface EpubRendition {
  display(target?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  on(event: string, cb: (...args: any[]) => void): void;
  currentLocation(): unknown;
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
  const { item, startChapterIndex, startChapterTitle, intraRatio: initialIntraRatio } =
    (location.state ?? {}) as {
      item: MediaItem;
      startChapterIndex?: number;
      startChapterTitle?: string;
      intraRatio?: number;
    };
  const { rcloneConfigPath, updateWatchProgress, watchProgress, audioState } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<EpubRendition | null>(null);
  const tocRef = useRef<Array<{ id: string; href: string; label: string }>>([]);

  const [settings, setSettings] = useState<ReaderSettings>({ fontSize: 16, theme: "dark" });
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const sessionId = useRef(`epub-${Date.now()}`);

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

        let arrayBuffer: ArrayBuffer | null = null;
        try {
          const raw = await invoke<any>("read_binary_file", { filePath: localPath });
          if (raw instanceof ArrayBuffer) {
            arrayBuffer = raw;
          } else if (raw instanceof Uint8Array) {
            arrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
          } else if (Array.isArray(raw)) {
            arrayBuffer = new Uint8Array(raw).buffer;
          } else if (raw && typeof raw === "object" && "data" in raw && Array.isArray((raw as any).data)) {
            arrayBuffer = new Uint8Array((raw as any).data).buffer;
          } else if (raw && typeof raw === "object" && "body" in raw && Array.isArray((raw as any).body)) {
            arrayBuffer = new Uint8Array((raw as any).body).buffer;
          }
        } catch (ipcErr) {
          console.warn("read_binary_file IPC invoke failed, attempting asset protocol fallback:", ipcErr);
        }

        if (!arrayBuffer) {
          const assetUrl = convertFileSrc(localPath);
          const resp = await fetch(assetUrl);
          if (!resp.ok) {
            throw new Error(`Failed to read EPUB file via asset protocol: HTTP ${resp.status}`);
          }
          arrayBuffer = await resp.arrayBuffer();
        }

        if (!mounted || !containerRef.current) return;

        const book = ePub(arrayBuffer) as EpubBook;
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

        // Index TOC in background without blocking initial render
        try {
          const nav = await book.loaded.navigation;
          if (nav?.toc) {
            const flat: Array<{ id: string; href: string; label: string }> = [];
            const flatten = (items: typeof nav.toc) => {
              for (const it of items) {
                if (it.label?.trim() && it.href) {
                  flat.push({ id: it.id, href: it.href, label: it.label.trim() });
                }
                if (it.subitems && it.subitems.length > 0) {
                  flatten(it.subitems);
                }
              }
            };
            flatten(nav.toc);
            tocRef.current = flat;
          }
        } catch {}

        let targetToDisplay: string | undefined = undefined;

        if (typeof startChapterIndex === "number" && tocRef.current[startChapterIndex]) {
          targetToDisplay = tocRef.current[startChapterIndex].href;
        } else if (startChapterTitle && tocRef.current.length > 0) {
          const cleanTitle = startChapterTitle.toLowerCase().replace(/[^\w\s]/g, "").trim();
          const match = tocRef.current.find((t) => {
            const cleanLabel = t.label.toLowerCase().replace(/[^\w\s]/g, "").trim();
            return cleanLabel.includes(cleanTitle) || cleanTitle.includes(cleanLabel);
          });
          if (match) targetToDisplay = match.href;
        }

        const existing = watchProgress[item.id];
        if (!targetToDisplay && existing?.cfi) {
          targetToDisplay = existing.cfi;
        }

        try {
          if (targetToDisplay) {
            await rendition.display(targetToDisplay);
          } else {
            await rendition.display();
          }
        } catch (dispErr) {
          console.warn("Failed displaying target CFI/href, falling back to start of book:", dispErr);
          await rendition.display();
        }

        if (targetToDisplay && initialIntraRatio && initialIntraRatio > 0 && initialIntraRatio < 1) {
          try {
            const loc = rendition.currentLocation() as any;
            const total = loc?.start?.displayed?.total;
            if (total && total > 1) {
              const targetPage = Math.max(1, Math.min(total, Math.round(total * initialIntraRatio)));
              for (let i = 1; i < targetPage; i++) {
                await rendition.next();
              }
            }
          } catch {}
        }
        setLoading(false);

        rendition.on("relocated", (loc: EpubLocation) => {
          if (loc?.start?.cfi && item) {
            updateWatchProgress({
              itemId: item.id,
              position: 0,
              duration: 0,
              cfi: loc.start.cfi,
              completed: false,
              lastWatchedAt: Date.now(),
            });

            const startLoc = loc.start as any;
            let matchedTocIndex = -1;
            let matchedTocTitle = "";
            if (startLoc?.href && tocRef.current.length > 0) {
              const baseHref = startLoc.href.split("#")[0].split("/").pop();
              const idx = tocRef.current.findIndex((t) => {
                const tBase = t.href.split("#")[0].split("/").pop();
                return (
                  tBase === baseHref ||
                  startLoc.href.includes(t.href) ||
                  t.href.includes(startLoc.href)
                );
              });
              if (idx >= 0) {
                matchedTocIndex = idx;
                matchedTocTitle = tocRef.current[idx].label;
              }
            }

            window.dispatchEvent(
              new CustomEvent("rcloneflix:reader-location", {
                detail: {
                  cfi: loc.start.cfi,
                  href: startLoc?.href,
                  displayedPage: startLoc?.displayed?.page,
                  displayedTotal: startLoc?.displayed?.total,
                  tocIndex: matchedTocIndex,
                  tocTitle: matchedTocTitle,
                  tocCount: tocRef.current.length,
                },
              })
            );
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

  // Decoupled Whispersync seek listener
  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail || !renditionRef.current) return;

      try {
        const { chapterIndex, chapterTitle, intraRatio, targetHref } = detail;
        let target = targetHref;

        if (!target && tocRef.current.length > 0) {
          if (typeof chapterIndex === "number" && tocRef.current[chapterIndex]) {
            target = tocRef.current[chapterIndex].href;
          } else if (chapterTitle) {
            const cleanTitle = chapterTitle.toLowerCase().replace(/[^\w\s]/g, "").trim();
            const match = tocRef.current.find((t) => {
              const cleanLabel = t.label.toLowerCase().replace(/[^\w\s]/g, "").trim();
              return cleanLabel.includes(cleanTitle) || cleanTitle.includes(cleanLabel);
            });
            if (match) target = match.href;
          }
        }

        if (target) {
          await renditionRef.current.display(target);

          if (intraRatio && intraRatio > 0 && intraRatio < 1) {
            const loc = renditionRef.current.currentLocation() as any;
            const total = loc?.start?.displayed?.total;
            if (total && total > 1) {
              const targetPage = Math.max(1, Math.min(total, Math.round(total * intraRatio)));
              for (let i = 1; i < targetPage; i++) {
                await renditionRef.current.next();
              }
            }
          }
        }
      } catch (err) {
        console.warn("Whispersync seek gracefully skipped on error:", err);
      }
    };

    window.addEventListener("rcloneflix:whispersync-seek", handler);
    return () => window.removeEventListener("rcloneflix:whispersync-seek", handler);
  }, []);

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

        <button
          onClick={() => setShowSettings(!showSettings)}
          className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/80 transition-colors"
        >
          <Type size={18} />
        </button>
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
      <div
        className="flex-1 relative flex items-center justify-center overflow-hidden"
        style={{ paddingBottom: audioState ? "72px" : "0" }}
      >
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
    </div>
  );
}
