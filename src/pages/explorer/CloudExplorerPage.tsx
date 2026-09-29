import { useState, useEffect, useMemo, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Folder, FolderDown, Download, HardDrive, Search, FileText,
  Film, Music, FileArchive, FileImage, File, ArrowLeft, ChevronRight,
  ExternalLink, CheckCircle2, Loader2, RefreshCw, FolderOpen,
  CloudDownload, AlertCircle, Zap, BookOpen, ArrowRightLeft
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStore, type MediaItem } from "../../store/appStore";
import { useToastStore } from "../../store/toastStore";
import { startFolderDownload } from "../../lib/tauri";
import { CloudTranscodeModal } from "../../components/library/CloudTranscodeModal";
import { AudiobookConverterModal } from "../../components/audiobooks/AudiobookConverterModal";
import { CloudTransferModal } from "../../components/explorer/CloudTransferModal";
import { CloudTransferDrawer } from "../../components/explorer/CloudTransferDrawer";
import { useCloudTransferStore } from "../../lib/kaggleTransfer";

type RcloneListItem = {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
};

type DownloadProgress = {
  download_id: string;
  total_files: number;
  completed_files: number;
  current_file: string;
  destination_path: string;
  status: string; // "downloading" | "completed" | "error"
  error?: string;
};

function formatSize(bytes: number): string {
  if (bytes <= 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getFileIcon(filename: string) {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (["mp4", "mkv", "avi", "mov", "webm", "m4v"].includes(ext)) return Film;
  if (["mp3", "flac", "m4a", "wav", "aac", "ogg"].includes(ext)) return Music;
  if (["jpg", "jpeg", "png", "webp", "gif", "avif", "bmp"].includes(ext)) return FileImage;
  if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) return FileArchive;
  if (["pdf", "epub", "txt", "md", "json"].includes(ext)) return FileText;
  return File;
}

const AUDIO_EXTS = ["mp3", "m4a", "aac", "flac", "ogg", "wav", "wma", "opus", "aiff"];

export function CloudExplorerPage() {
  const { remotes, rcloneConfigPath } = useAppStore();
  const [selectedRemote, setSelectedRemote] = useState<string>(
    remotes.length > 0 ? remotes[0].name : ""
  );
  const [segments, setSegments] = useState<string[]>([]);
  const [items, setItems] = useState<RcloneListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeDownloads, setActiveDownloads] = useState<Record<string, DownloadProgress>>({});
  const [transcodeTarget, setTranscodeTarget] = useState<{ sourceInput: string; title: string } | null>(null);
  const [showAudiobookConverter, setShowAudiobookConverter] = useState(false);
  const [selectedBookForConvert, setSelectedBookForConvert] = useState<MediaItem[]>([]);
  const [folderConverting, setFolderConverting] = useState<string | null>(null);
  const [selectedItemNames, setSelectedItemNames] = useState<Set<string>>(new Set());
  const [transferTarget, setTransferTarget] = useState<{ items: RcloneListItem[]; isSingle: boolean } | null>(null);
  const [showTransferDrawer, setShowTransferDrawer] = useState<boolean>(false);

  const cloudTransferJobs = useCloudTransferStore((s) => s.jobs);
  const activeTransferCount = useMemo(() => {
    return Object.values(cloudTransferJobs).filter(
      (j) => j.status === "queued" || j.status === "running"
    ).length;
  }, [cloudTransferJobs]);

  // Current remote path (e.g. "odrivecrypt:" or "odrivecrypt:/Movies/Action")
  const currentPath = useMemo(() => {
    if (!selectedRemote) return "";
    return segments.length > 0
      ? `${selectedRemote}:/${segments.join("/")}`
      : `${selectedRemote}:`;
  }, [selectedRemote, segments]);

  // Audio files in the currently viewed folder
  const currentFolderAudioFiles = useMemo(() => {
    return items
      .filter(
        (it) =>
          !it.is_dir &&
          AUDIO_EXTS.includes(it.name.split(".").pop()?.toLowerCase() || "")
      )
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      );
  }, [items]);

  // Listen to download progress events from Tauri backend
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    listen<DownloadProgress>("download-progress", (event) => {
      const payload = event.payload;
      setActiveDownloads((prev) => ({
        ...prev,
        [payload.download_id]: payload,
      }));

      if (payload.status === "completed") {
        useToastStore.getState().addToast(`Downloaded: ${payload.current_file}`, "success");
      } else if (payload.status === "error") {
        useToastStore.getState().addToast(`Download failed: ${payload.error || "Unknown error"}`, "error");
      }
    }).then((fn) => {
      unlistenFn = fn;
    });

    return () => {
      if (unlistenFn) unlistenFn();
    };
  }, []);

  // Fetch directory listing whenever currentPath or remote changes
  const fetchDirectory = useCallback(() => {
    if (!selectedRemote) return;

    setLoading(true);
    setError(null);

    invoke<RcloneListItem[]>("list_remote_path", {
      configPath: rcloneConfigPath || "",
      remotePath: currentPath,
    })
      .then((result) => {
        // Sort directories first, then alphabetically
        const sorted = [...result].sort((a, b) => {
          if (a.is_dir && !b.is_dir) return -1;
          if (!a.is_dir && b.is_dir) return 1;
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        });
        setItems(sorted);
        setSelectedItemNames(new Set());
        setLoading(false);
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  }, [selectedRemote, rcloneConfigPath, currentPath]);

  useEffect(() => {
    fetchDirectory();
  }, [fetchDirectory]);

  // Helper to map RcloneListItems into audiobook MediaItem structures
  const buildMediaItemsFromRcloneFiles = (
    folderName: string,
    folderRemotePath: string,
    files: RcloneListItem[]
  ): MediaItem[] => {
    const audioFiles = files
      .filter(
        (f) =>
          !f.is_dir &&
          AUDIO_EXTS.includes(f.name.split(".").pop()?.toLowerCase() || "")
      )
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      );

    const coverFile = files.find(
      (f) => !f.is_dir && /^cover\.(jpe?g|png|webp)$/i.test(f.name)
    );
    let coverUrl: string | undefined = undefined;
    if (coverFile) {
      coverUrl = `${folderRemotePath.replace(/\/$/, "")}/${coverFile.name}`;
    }

    let author = "";
    let title = folderName;
    if (folderName.includes(" - ")) {
      const parts = folderName.split(" - ");
      author = parts[0].trim();
      title = parts.slice(1).join(" - ").replace(/\s*audiobook$/i, "").trim();
    } else {
      title = folderName.replace(/\s*audiobook$/i, "").trim();
    }

    const now = Date.now();
    return audioFiles.map((file, idx) => {
      const remoteFilePath = `${folderRemotePath.replace(/\/$/, "")}/${file.name}`;
      const withoutExt = file.name.replace(/\.[^/.]+$/, "");
      let trackTitle = withoutExt;
      const dashParts = withoutExt.split(" - ");
      if (dashParts.length > 1) {
        const lastPart = dashParts[dashParts.length - 1].trim();
        if (/^\d+$/.test(lastPart)) {
          trackTitle = `Chapter ${parseInt(lastPart, 10)}`;
        } else {
          trackTitle = lastPart;
        }
      }

      return {
        id: `cloud-audio-${idx}-${encodeURIComponent(remoteFilePath)}`,
        title: trackTitle,
        album: title,
        author: author || undefined,
        artist: author || undefined,
        posterUrl: coverUrl,
        libraryId: "explorer",
        remotePath: remoteFilePath,
        filename: file.name,
        libraryType: "audiobooks",
        groupType: "book",
        addedAt: now,
        lastScannedAt: now,
      };
    });
  };

  const handleConvertCurrentFolder = () => {
    if (currentFolderAudioFiles.length === 0) {
      useToastStore.getState().addToast("No audio files (.mp3, .m4a, etc.) found in this folder.", "error");
      return;
    }
    const folderName = segments.length > 0 ? segments[segments.length - 1] : selectedRemote;
    const mediaItems = buildMediaItemsFromRcloneFiles(folderName, currentPath, items);
    setSelectedBookForConvert(mediaItems);
    setShowAudiobookConverter(true);
  };

  const handleConvertSubfolder = async (folderName: string) => {
    const subfolderRemotePath = segments.length > 0
      ? `${selectedRemote}:/${segments.join("/")}/${folderName}`
      : `${selectedRemote}:${folderName}`;

    setFolderConverting(folderName);
    try {
      const files = await invoke<RcloneListItem[]>("list_remote_path", {
        configPath: rcloneConfigPath || "",
        remotePath: subfolderRemotePath,
      });

      const audioFiles = files.filter(
        (f) => !f.is_dir && AUDIO_EXTS.includes(f.name.split(".").pop()?.toLowerCase() || "")
      );

      if (audioFiles.length === 0) {
        useToastStore.getState().addToast(
          `No audio files found in "${folderName}".`,
          "error"
        );
        return;
      }

      const mediaItems = buildMediaItemsFromRcloneFiles(folderName, subfolderRemotePath, files);
      setSelectedBookForConvert(mediaItems);
      setShowAudiobookConverter(true);
    } catch (err: any) {
      useToastStore.getState().addToast(
        `Failed to scan folder: ${err?.message || String(err)}`,
        "error"
      );
    } finally {
      setFolderConverting(null);
    }
  };

  const handleConvertSingleFile = (file: RcloneListItem) => {
    const folderName = segments.length > 0 ? segments[segments.length - 1] : selectedRemote;
    const mediaItems = buildMediaItemsFromRcloneFiles(folderName, currentPath, [file]);
    setSelectedBookForConvert(mediaItems);
    setShowAudiobookConverter(true);
  };

  // Filter items by search query
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return items;
    const q = searchQuery.toLowerCase();
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, searchQuery]);

  const handleDownloadFile = async (item: RcloneListItem) => {
    if (!rcloneConfigPath) return;
    const downloadId = `dl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const remoteFilePath = segments.length > 0
      ? `${selectedRemote}:/${segments.join("/")}/${item.name}`
      : `${selectedRemote}:${item.name}`;

    try {
      useToastStore.getState().addToast(`Starting download: ${item.name}`, "info");
      await invoke("start_download", {
        configPath: rcloneConfigPath,
        downloadId,
        items: [
          {
            remote_path: remoteFilePath,
            filename: item.name,
            subfolder: null,
          },
        ],
        destinationDir: null,
      });
    } catch (err: any) {
      useToastStore.getState().addToast(`Failed to start download: ${err.message || String(err)}`, "error");
    }
  };

  const handleDownloadFolder = async (folderName?: string) => {
    if (!rcloneConfigPath) return;
    const targetFolder = folderName || (segments.length > 0 ? segments[segments.length - 1] : selectedRemote);
    const targetRemotePath = folderName
      ? (segments.length > 0 ? `${selectedRemote}:/${segments.join("/")}/${folderName}` : `${selectedRemote}:${folderName}`)
      : currentPath;

    const downloadId = `dl-folder-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    try {
      useToastStore.getState().addToast(`Downloading folder: ${targetFolder}`, "info");
      await startFolderDownload(
        rcloneConfigPath,
        downloadId,
        targetRemotePath,
        targetFolder
      );
    } catch (err: any) {
      useToastStore.getState().addToast(`Failed to download folder: ${err.message || String(err)}`, "error");
    }
  };

  const handleOpenDownloadsFolder = () => {
    invoke("open_download_folder", { path: null }).catch(() => {});
  };

  const handleDownloadBatch = async () => {
    if (!rcloneConfigPath || selectedItemNames.size === 0) return;
    const selectedList = items.filter((it) => selectedItemNames.has(it.name));
    const downloadId = `dl-batch-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const itemsPayload = selectedList.map((item) => {
      const remoteFilePath = segments.length > 0
        ? `${selectedRemote}:/${segments.join("/")}/${item.name}`
        : `${selectedRemote}:${item.name}`;
      return {
        remote_path: remoteFilePath,
        filename: item.name,
        subfolder: null,
      };
    });

    try {
      useToastStore.getState().addToast(`Starting batch download of ${selectedList.length} items...`, "info");
      await invoke("start_download", {
        configPath: rcloneConfigPath,
        downloadId,
        items: itemsPayload,
        destinationDir: null,
      });
      setSelectedItemNames(new Set());
    } catch (err: any) {
      useToastStore.getState().addToast(`Failed batch download: ${err.message || String(err)}`, "error");
    }
  };

  const handleOpenTransferBatch = () => {
    const selectedList = items.filter((it) => selectedItemNames.has(it.name));
    if (selectedList.length === 0) return;
    setTransferTarget({
      items: selectedList,
      isSingle: false,
    });
  };

  const handleOpenTransferSingle = (item: RcloneListItem) => {
    setTransferTarget({
      items: [item],
      isSingle: true,
    });
  };

  const handleOpenTransferFolder = () => {
    setTransferTarget({
      items: [],
      isSingle: false,
    });
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-void">
      {/* Header Toolbar */}
      <div className="px-8 py-6 border-b border-border/60 bg-surface/40 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent">
              <CloudDownload size={20} />
            </div>
            <h1 className="font-display text-2xl text-bright tracking-wide">
              CLOUD EXPLORER
            </h1>
          </div>
          <p className="text-subtle font-body text-xs mt-1">
            Browse any cloud remote directly and download files or entire folders
          </p>
        </div>

        {/* Remote Selector & Action Controls */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 bg-panel border border-border rounded-xl px-3 py-1.5">
            <HardDrive size={14} className="text-accent" />
            <select
              value={selectedRemote}
              onChange={(e) => {
                setSelectedRemote(e.target.value);
                setSegments([]);
              }}
              className="bg-transparent text-bright font-mono text-xs focus:outline-none cursor-pointer"
            >
              {remotes.map((r) => (
                <option key={r.name} value={r.name} className="bg-surface text-bright">
                  {r.name} ({r.type})
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={fetchDirectory}
            disabled={loading}
            className="p-2 rounded-xl bg-panel border border-border text-subtle hover:text-bright hover:bg-surface transition-all disabled:opacity-50"
            title="Refresh current folder"
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>

          <button
            onClick={handleOpenDownloadsFolder}
            className="px-3 py-2 rounded-xl bg-panel border border-border text-subtle hover:text-bright hover:border-accent/40 font-body text-xs flex items-center gap-1.5 transition-all"
            title="Open default ~/Downloads/RcloneFlix folder"
          >
            <FolderOpen size={14} className="text-teal" />
            <span>Downloads</span>
          </button>

          <button
            onClick={() => setShowTransferDrawer(true)}
            className="px-3 py-2 rounded-xl bg-panel border border-border text-subtle hover:text-bright hover:border-accent/40 font-body text-xs flex items-center gap-1.5 transition-all relative"
            title="Open Cloud Transfers Panel"
          >
            <ArrowRightLeft size={14} className="text-accent" />
            <span>Transfers</span>
            {activeTransferCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-accent text-void font-mono text-[10px] font-bold animate-pulse">
                {activeTransferCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Breadcrumb & Filter Bar */}
      <div className="px-8 py-3 border-b border-border/40 bg-surface/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Breadcrumb Navigation */}
        <div className="flex items-center gap-1.5 overflow-x-auto text-xs font-mono text-subtle py-1">
          {segments.length > 0 && (
            <button
              onClick={() => setSegments(segments.slice(0, -1))}
              className="p-1 rounded-md hover:text-bright hover:bg-panel transition-colors mr-1"
              title="Go up one folder"
            >
              <ArrowLeft size={14} />
            </button>
          )}

          <button
            onClick={() => setSegments([])}
            className={`hover:text-accent transition-colors ${
              segments.length === 0 ? "text-bright font-bold" : "text-subtle"
            }`}
          >
            {selectedRemote}:
          </button>

          {segments.map((seg, idx) => {
            const isLast = idx === segments.length - 1;
            return (
              <div key={idx} className="flex items-center gap-1.5 flex-shrink-0">
                <ChevronRight size={12} className="text-border" />
                <button
                  onClick={() => setSegments(segments.slice(0, idx + 1))}
                  className={`hover:text-accent transition-colors ${
                    isLast ? "text-bright font-bold" : "text-subtle"
                  }`}
                >
                  {seg}
                </button>
              </div>
            );
          })}
        </div>

        {/* Search & Download Folder button */}
        <div className="flex items-center gap-2.5">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter items..."
              className="pl-8 pr-3 py-1.5 rounded-xl bg-panel border border-border text-bright placeholder-subtle/50 text-xs font-body focus:outline-none focus:border-accent w-48 sm:w-56 transition-all"
            />
          </div>

          {currentFolderAudioFiles.length > 0 && (
            <button
              onClick={handleConvertCurrentFolder}
              className="px-3 py-1.5 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 text-purple-400 border border-purple-500/30 font-body text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm"
              title={`Convert ${currentFolderAudioFiles.length} audio file(s) into a chapterized M4B audiobook`}
            >
              <BookOpen size={13} />
              <span>Convert to M4B ({currentFolderAudioFiles.length})</span>
            </button>
          )}

          {segments.length > 0 && (
            <>
              <button
                onClick={() => handleDownloadFolder()}
                className="px-3 py-1.5 rounded-xl bg-teal/10 hover:bg-teal/20 text-teal border border-teal/30 font-body text-xs font-semibold flex items-center gap-1.5 transition-all"
                title="Download entire current folder"
              >
                <FolderDown size={13} />
                <span>Download Folder</span>
              </button>

              <button
                onClick={() => handleOpenTransferFolder()}
                className="px-3 py-1.5 rounded-xl bg-accent/10 hover:bg-accent/20 text-accent border border-accent/30 font-body text-xs font-semibold flex items-center gap-1.5 transition-all"
                title="Transfer entire current folder to another remote via Kaggle"
              >
                <ArrowRightLeft size={13} />
                <span>Transfer Folder</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Listing Area */}
      <div className="flex-1 overflow-y-auto p-8">
        {loading ? (
          <div className="h-64 flex flex-col items-center justify-center gap-3 text-subtle">
            <Loader2 size={36} className="text-accent animate-spin" />
            <span className="font-body text-xs">Listing files on {currentPath}...</span>
          </div>
        ) : error ? (
          <div className="p-6 rounded-2xl bg-danger/10 border border-danger/30 text-danger max-w-lg mx-auto text-center space-y-2 mt-12">
            <AlertCircle size={28} className="mx-auto" />
            <p className="font-body text-sm font-semibold">Failed to read directory</p>
            <p className="font-mono text-xs text-danger/80">{error}</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center gap-2 text-subtle text-center">
            <Folder size={40} className="text-subtle/40" />
            <p className="font-body text-sm font-medium text-bright">
              {searchQuery ? "No matching files or folders" : "This directory is empty"}
            </p>
            <p className="font-body text-xs">
              {searchQuery ? "Try refining your search filter" : "No items found in this cloud folder"}
            </p>
          </div>
        ) : (
          <div className="border border-border/80 rounded-2xl overflow-hidden bg-surface/30">
            {/* Table Header */}
            <div className="grid grid-cols-12 px-5 py-3 border-b border-border/60 bg-panel/60 text-subtle font-mono text-[11px] uppercase tracking-wider items-center">
              <div className="col-span-7 sm:col-span-8 flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={filteredItems.length > 0 && filteredItems.every((it) => selectedItemNames.has(it.name))}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedItemNames(new Set(filteredItems.map((it) => it.name)));
                    } else {
                      setSelectedItemNames(new Set());
                    }
                  }}
                  className="w-3.5 h-3.5 rounded accent-accent cursor-pointer"
                  title="Select all items in folder"
                />
                <span>Name</span>
              </div>
              <div className="col-span-3 sm:col-span-2 text-right">Size</div>
              <div className="col-span-2 text-right">Actions</div>
            </div>

            {/* Table Rows */}
            <div className="divide-y divide-border/30">
              {filteredItems.map((item) => {
                const Icon = item.is_dir ? Folder : getFileIcon(item.name);
                const isSelected = selectedItemNames.has(item.name);
                return (
                  <div
                    key={item.name}
                    className={`grid grid-cols-12 px-5 py-3 items-center transition-colors group cursor-default ${
                      isSelected ? "bg-accent/10 border-l-2 border-accent" : "hover:bg-panel/40"
                    }`}
                  >
                    {/* Name, Checkbox & Icon */}
                    <div className="col-span-7 sm:col-span-8 flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => {
                          e.stopPropagation();
                          const next = new Set(selectedItemNames);
                          if (e.target.checked) {
                            next.add(item.name);
                          } else {
                            next.delete(item.name);
                          }
                          setSelectedItemNames(next);
                        }}
                        className="w-3.5 h-3.5 rounded accent-accent cursor-pointer flex-shrink-0"
                      />
                      <div
                        onClick={() => {
                          if (item.is_dir) {
                            setSegments([...segments, item.name]);
                            setSearchQuery("");
                          }
                        }}
                        className={`flex items-center gap-3 min-w-0 truncate ${
                          item.is_dir ? "cursor-pointer" : ""
                        }`}
                      >
                        <Icon
                          size={18}
                          className={
                            item.is_dir
                              ? "text-accent flex-shrink-0 group-hover:scale-110 transition-transform"
                              : "text-subtle flex-shrink-0"
                          }
                        />
                        <span
                          className={`font-body text-sm truncate ${
                            item.is_dir
                              ? "text-bright font-medium group-hover:text-accent transition-colors"
                              : "text-bright/90"
                          }`}
                        >
                          {item.name}
                        </span>
                      </div>
                    </div>

                    {/* Size */}
                    <div className="col-span-3 sm:col-span-2 text-right font-mono text-xs text-subtle">
                      {item.is_dir ? "--" : formatSize(item.size)}
                    </div>

                    {/* Actions */}
                    <div className="col-span-2 flex items-center justify-end gap-1.5">
                      {item.is_dir ? (
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenTransferSingle(item);
                            }}
                            className="p-1.5 rounded-lg bg-panel hover:bg-accent/20 text-subtle hover:text-accent border border-border/50 hover:border-accent/30 transition-all flex items-center gap-1 text-[11px] font-mono px-2"
                            title={`Cloud Transfer folder "${item.name}" to another remote via Kaggle`}
                          >
                            <ArrowRightLeft size={13} />
                            <span className="hidden sm:inline">Transfer</span>
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleConvertSubfolder(item.name);
                            }}
                            disabled={folderConverting === item.name}
                            className="p-1.5 rounded-lg bg-panel hover:bg-purple-500/20 text-subtle hover:text-purple-400 border border-border/50 hover:border-purple-500/30 transition-all flex items-center gap-1 text-[11px] font-mono px-2"
                            title={`Convert folder "${item.name}" into an M4B Audiobook`}
                          >
                            {folderConverting === item.name ? (
                              <Loader2 size={13} className="animate-spin text-purple-400" />
                            ) : (
                              <BookOpen size={13} />
                            )}
                            <span className="hidden sm:inline">Convert to M4B</span>
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownloadFolder(item.name);
                            }}
                            className="p-1.5 rounded-lg bg-panel hover:bg-teal/20 text-subtle hover:text-teal border border-border/50 hover:border-teal/30 transition-all"
                            title={`Download folder: ${item.name}`}
                          >
                            <FolderDown size={14} />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            onClick={() => handleOpenTransferSingle(item)}
                            className="p-1.5 rounded-lg bg-panel hover:bg-accent/20 text-subtle hover:text-accent border border-border/50 hover:border-accent/30 transition-all opacity-0 group-hover:opacity-100 flex items-center gap-1 text-[11px] font-mono px-2"
                            title={`Cloud Transfer "${item.name}" to another remote via Kaggle`}
                          >
                            <ArrowRightLeft size={13} />
                            <span className="hidden sm:inline">Transfer</span>
                          </button>
                          {AUDIO_EXTS.includes(
                            item.name.split(".").pop()?.toLowerCase() || ""
                          ) && (
                            <button
                              onClick={() => handleConvertSingleFile(item)}
                              className="p-1.5 rounded-lg bg-panel hover:bg-purple-500/20 text-subtle hover:text-purple-400 border border-border/50 hover:border-purple-500/30 transition-all opacity-0 group-hover:opacity-100 flex items-center gap-1 text-[11px] font-mono px-2"
                              title={`Convert "${item.name}" to M4B Audiobook`}
                            >
                              <BookOpen size={13} />
                              <span className="hidden sm:inline">M4B</span>
                            </button>
                          )}
                          {["mp4", "mkv", "avi", "mov", "webm", "m4v", "ts", "m2ts"].includes(
                            item.name.split(".").pop()?.toLowerCase() || ""
                          ) && (
                            <button
                              onClick={() => {
                                const remoteFilePath = segments.length > 0
                                  ? `${selectedRemote}:/${segments.join("/")}/${item.name}`
                                  : `${selectedRemote}:${item.name}`;
                                setTranscodeTarget({
                                  sourceInput: remoteFilePath,
                                  title: item.name,
                                });
                              }}
                              className="p-1.5 rounded-lg bg-panel hover:bg-accent/20 text-accent border border-border/50 hover:border-accent/40 transition-all opacity-0 group-hover:opacity-100 flex items-center gap-1 text-[11px] font-mono px-2"
                              title={`Cloud Transcode to AV1 (Kaggle): ${item.name}`}
                            >
                              <Zap size={13} />
                              <span className="hidden sm:inline">Transcode</span>
                            </button>
                          )}
                          <button
                            onClick={() => handleDownloadFile(item)}
                            className="p-1.5 rounded-lg bg-panel hover:bg-accent text-subtle hover:text-void border border-border/50 hover:border-accent transition-all opacity-0 group-hover:opacity-100"
                            title={`Download file: ${item.name}`}
                          >
                            <Download size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Active Downloads Floating Progress Bar */}
      {Object.values(activeDownloads).filter((d) => d.status === "downloading").length > 0 && (
        <div className="p-4 bg-panel border-t border-border flex items-center justify-between shadow-2xl">
          <div className="flex items-center gap-3">
            <Loader2 size={18} className="text-accent animate-spin" />
            <div>
              <p className="font-body text-xs font-semibold text-bright">
                Downloading {Object.values(activeDownloads).filter((d) => d.status === "downloading").length} item(s)...
              </p>
              <p className="font-mono text-[11px] text-subtle">
                Files saved to ~/Downloads/RcloneFlix
              </p>
            </div>
          </div>
          <button
            onClick={handleOpenDownloadsFolder}
            className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5"
          >
            <FolderOpen size={13} />
            <span>Open Folder</span>
          </button>
        </div>
      )}

      {/* Floating Batch Selection Bar */}
      <AnimatePresence>
        {selectedItemNames.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 30 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 px-5 py-3 rounded-2xl bg-panel/95 border border-accent/40 shadow-2xl backdrop-blur-xl flex items-center gap-4 text-xs font-mono"
          >
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
              <span className="text-bright font-semibold">
                {selectedItemNames.size} item{selectedItemNames.size === 1 ? "" : "s"} selected
              </span>
            </div>

            <div className="h-4 w-px bg-border/60" />

            <button
              onClick={handleOpenTransferBatch}
              className="px-3.5 py-1.5 rounded-xl bg-accent text-void font-bold flex items-center gap-1.5 hover:bg-accent-hover transition-all shadow-md"
            >
              <ArrowRightLeft size={13} />
              <span>Cloud Transfer (Kaggle)</span>
            </button>

            <button
              onClick={handleDownloadBatch}
              className="px-3 py-1.5 rounded-xl bg-teal/15 hover:bg-teal/25 text-teal border border-teal/30 font-semibold flex items-center gap-1.5 transition-all"
            >
              <Download size={13} />
              <span>Download Selected</span>
            </button>

            <button
              onClick={() => setSelectedItemNames(new Set())}
              className="px-2.5 py-1.5 rounded-xl hover:bg-surface text-subtle hover:text-bright transition-colors"
            >
              Clear
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Cloud Transcode Modal */}
      {transcodeTarget && (
        <CloudTranscodeModal
          isOpen={true}
          onClose={() => setTranscodeTarget(null)}
          sourceInput={transcodeTarget.sourceInput}
          initialTitle={transcodeTarget.title}
        />
      )}

      {/* Cloud Transfer Modal */}
      {transferTarget && (
        <CloudTransferModal
          isOpen={true}
          onClose={() => setTransferTarget(null)}
          sourceRemote={selectedRemote}
          sourcePath={currentPath}
          items={transferTarget.items}
          isSingleItem={transferTarget.isSingle}
          onDispatched={() => {
            setSelectedItemNames(new Set());
            setShowTransferDrawer(true);
          }}
        />
      )}

      {/* Cloud Transfer Drawer */}
      <CloudTransferDrawer
        isOpen={showTransferDrawer}
        onClose={() => setShowTransferDrawer(false)}
      />

      {/* Audiobook M4B Converter Modal */}
      {showAudiobookConverter && selectedBookForConvert.length > 0 && (
        <AudiobookConverterModal
          items={selectedBookForConvert}
          onClose={() => {
            setShowAudiobookConverter(false);
            setSelectedBookForConvert([]);
          }}
          onSuccess={(out) => {
            setShowAudiobookConverter(false);
            setSelectedBookForConvert([]);
            useToastStore.getState().addToast(`M4B Audiobook created: ${out}`, "success");
          }}
        />
      )}
    </div>
  );
}
