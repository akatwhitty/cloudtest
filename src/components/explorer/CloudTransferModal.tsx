import { useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  ArrowRightLeft,
  Copy,
  Move,
  RefreshCw,
  HardDrive,
  Sliders,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Folder,
  File,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { useToastStore } from "../../store/toastStore";
import {
  dispatchKaggleTransfer,
  useCloudTransferStore,
  type TransferOperation,
} from "../../lib/kaggleTransfer";

type RcloneListItem = {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
};

type Props = {
  isOpen: boolean;
  onClose: () => void;
  sourceRemote: string;
  sourcePath: string; // e.g. "odrivecrypt:/Movies"
  items?: RcloneListItem[]; // selected items if batch, or single item
  isSingleItem?: boolean;
  onDispatched?: () => void;
};

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function CloudTransferModal({
  isOpen,
  onClose,
  sourceRemote,
  sourcePath,
  items = [],
  isSingleItem = false,
  onDispatched,
}: Props) {
  const { remotes, kaggleUsername, kaggleKey, rcloneConfigContent } = useAppStore();
  const addToast = useToastStore((s) => s.addToast);
  const addJob = useCloudTransferStore((s) => s.addJob);

  // Available destination remotes
  const destinationRemotes = useMemo(() => {
    return remotes.map((r) => r.name);
  }, [remotes]);

  // Form state
  const [operation, setOperation] = useState<TransferOperation>("copy");
  const [destRemote, setDestRemote] = useState<string>(() => {
    const other = destinationRemotes.find((r) => r !== sourceRemote);
    return other || sourceRemote || "";
  });

  // Default destination path (e.g. mirror folder name or root)
  const defaultSubfolder = useMemo(() => {
    if (isSingleItem && items.length === 1) {
      // If single file or single folder
      return "";
    }
    // Extract subfolder from sourcePath (e.g. "odrivecrypt:/Movies/Action" -> "Movies/Action")
    const match = sourcePath.match(/^[^:]*:\/?(.*)$/);
    return match ? match[1].replace(/^\/+|\/+$/g, "") : "";
  }, [sourcePath, isSingleItem, items]);

  const [destFolder, setDestFolder] = useState<string>(defaultSubfolder);
  const [transfers, setTransfers] = useState<number>(4);
  const [checkers, setCheckers] = useState<number>(8);
  const [driveServerSide, setDriveServerSide] = useState<boolean>(true);
  const [dryRun, setDryRun] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [showItemsList, setShowItemsList] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");

  // Total size of selected items
  const totalSizeBytes = useMemo(() => {
    return items.reduce((sum, it) => sum + (it.size > 0 ? it.size : 0), 0);
  }, [items]);

  // Destination preview string
  const cleanDestPath = useMemo(() => {
    const cleanFolder = destFolder.trim().replace(/^\/+/, "");
    if (!cleanFolder) return `${destRemote}:`;
    return `${destRemote}:/${cleanFolder}`;
  }, [destRemote, destFolder]);

  // Transfer title
  const transferTitle = useMemo(() => {
    if (isSingleItem && items.length === 1) {
      return items[0].name;
    }
    if (items.length > 1) {
      return `${items.length} items from ${sourceRemote}`;
    }
    const cleanSource = sourcePath.split("/").filter(Boolean).pop() || sourceRemote;
    return cleanSource;
  }, [isSingleItem, items, sourcePath, sourceRemote]);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    setErrorMsg("");

    if (!kaggleUsername?.trim() || !kaggleKey?.trim()) {
      setErrorMsg(
        "Kaggle API credentials not found. Please configure them in Settings -> Cloud Transcoder / Transfers."
      );
      return;
    }

    if (!destRemote) {
      setErrorMsg("Please select a destination remote.");
      return;
    }

    setIsSubmitting(true);

    try {
      const jobId = `transfer-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

      // Calculate batch items list if applicable
      let batchItemsArg: string[] | undefined = undefined;
      let effectiveSource = sourcePath;

      if (items.length > 0) {
        if (isSingleItem && items.length === 1) {
          // Single item transfer
          const item = items[0];
          effectiveSource = sourcePath.endsWith("/")
            ? `${sourcePath}${item.name}`
            : `${sourcePath}/${item.name}`;
          batchItemsArg = undefined;
        } else {
          // Batch transfer of selected items within source folder
          batchItemsArg = items.map((it) => it.name);
          effectiveSource = sourcePath;
        }
      }

      const res = await dispatchKaggleTransfer({
        job_id: jobId,
        operation,
        source: effectiveSource,
        destination: cleanDestPath,
        batch_items: batchItemsArg,
        transfers,
        checkers,
        drive_server_side_copy: driveServerSide,
        dry_run: dryRun,
        rclone_config_snippet: rcloneConfigContent || undefined,
      });

      // Add to persistent store
      addJob({
        id: jobId,
        title: transferTitle,
        operation,
        source: effectiveSource,
        destination: cleanDestPath,
        batchItems: batchItemsArg,
        kernelSlug: res.kernel_slug,
        kernelUrl: res.url,
        status: "queued",
        createdAt: Date.now(),
        transfers,
        checkers,
        dryRun,
      });

      addToast(
        `🚀 Dispatched Cloud ${operation.toUpperCase()}: "${transferTitle}" to Kaggle!`,
        "success"
      );

      onClose();
      if (onDispatched) {
        onDispatched();
      }
    } catch (err: any) {
      console.error("Cloud transfer dispatch error:", err);
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-void/80 backdrop-blur-md">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="relative w-full max-w-2xl bg-panel border border-border/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-border/60 bg-surface/50 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent">
              <ArrowRightLeft size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-lg text-bright tracking-wide">
                  CLOUD-TO-CLOUD TRANSFER
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-accent/15 border border-accent/30 text-accent font-mono text-[10px] uppercase font-semibold">
                  Kaggle 1Gbps+
                </span>
              </div>
              <p className="text-subtle font-body text-xs mt-0.5">
                Execute direct transfers off-device with zero local bandwidth usage
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-subtle hover:text-bright hover:bg-surface border border-transparent hover:border-border transition-all"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Source Card */}
          <div className="p-4 rounded-xl bg-surface/40 border border-border/60 space-y-2">
            <div className="flex items-center justify-between text-xs font-mono text-subtle uppercase tracking-wider">
              <span>Source Remote & Path</span>
              {items.length > 0 && (
                <span className="text-bright">
                  {items.length} {items.length === 1 ? "item" : "items"}
                  {totalSizeBytes > 0 ? ` (${formatBytes(totalSizeBytes)})` : ""}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-sm font-mono text-bright break-all">
              <HardDrive size={15} className="text-accent flex-shrink-0" />
              <span>{sourcePath}</span>
            </div>

            {/* If Batch items, preview toggle */}
            {items.length > 0 && !isSingleItem && (
              <div className="pt-2 border-t border-border/30">
                <button
                  type="button"
                  onClick={() => setShowItemsList(!showItemsList)}
                  className="flex items-center gap-1.5 text-xs text-accent hover:underline font-mono"
                >
                  <span>{showItemsList ? "Hide selected items" : `Preview ${items.length} selected items`}</span>
                  {showItemsList ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>

                {showItemsList && (
                  <div className="mt-2 max-h-36 overflow-y-auto space-y-1 pr-1 font-mono text-xs text-subtle bg-panel/70 p-2.5 rounded-lg border border-border/40">
                    {items.map((it) => (
                      <div key={it.name} className="flex items-center justify-between py-0.5">
                        <div className="flex items-center gap-1.5 truncate">
                          {it.is_dir ? (
                            <Folder size={12} className="text-accent flex-shrink-0" />
                          ) : (
                            <File size={12} className="text-subtle flex-shrink-0" />
                          )}
                          <span className="truncate text-bright/90">{it.name}</span>
                        </div>
                        <span className="text-[11px] text-subtle/80 flex-shrink-0 ml-2">
                          {it.is_dir ? "folder" : formatBytes(it.size)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Operation Selector */}
          <div>
            <label className="block text-xs font-mono uppercase tracking-wider text-subtle mb-2">
              Select Operation Mode
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Copy */}
              <button
                type="button"
                onClick={() => setOperation("copy")}
                className={`p-3.5 rounded-xl border text-left transition-all relative ${
                  operation === "copy"
                    ? "bg-accent/10 border-accent text-bright shadow-sm ring-1 ring-accent"
                    : "bg-surface/30 border-border/70 hover:bg-surface/60 text-subtle hover:text-bright"
                }`}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <Copy size={16} className={operation === "copy" ? "text-accent" : "text-subtle"} />
                  <span className="font-display text-sm tracking-wide text-bright">COPY</span>
                </div>
                <p className="font-body text-[11px] text-subtle leading-tight">
                  Non-destructive copy. Duplicates files to destination without touching source.
                </p>
              </button>

              {/* Move */}
              <button
                type="button"
                onClick={() => setOperation("move")}
                className={`p-3.5 rounded-xl border text-left transition-all relative ${
                  operation === "move"
                    ? "bg-amber-500/10 border-amber-500 text-bright shadow-sm ring-1 ring-amber-500"
                    : "bg-surface/30 border-border/70 hover:bg-surface/60 text-subtle hover:text-bright"
                }`}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <Move size={16} className={operation === "move" ? "text-amber-400" : "text-subtle"} />
                  <span className="font-display text-sm tracking-wide text-bright">MOVE</span>
                </div>
                <p className="font-body text-[11px] text-subtle leading-tight">
                  Transfers to destination and deletes files from source once safely verified.
                </p>
              </button>

              {/* Sync */}
              <button
                type="button"
                onClick={() => setOperation("sync")}
                className={`p-3.5 rounded-xl border text-left transition-all relative ${
                  operation === "sync"
                    ? "bg-purple-500/10 border-purple-500 text-bright shadow-sm ring-1 ring-purple-500"
                    : "bg-surface/30 border-border/70 hover:bg-surface/60 text-subtle hover:text-bright"
                }`}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <RefreshCw size={16} className={operation === "sync" ? "text-purple-400" : "text-subtle"} />
                  <span className="font-display text-sm tracking-wide text-bright">SYNC</span>
                </div>
                <p className="font-body text-[11px] text-subtle leading-tight">
                  Mirrors destination to match source. Deletes destination files not in source.
                </p>
              </button>
            </div>
            {operation === "sync" && (
              <p className="flex items-center gap-1.5 text-xs text-purple-400 font-mono mt-2 bg-purple-500/10 p-2 rounded-lg border border-purple-500/20">
                <ShieldAlert size={14} className="flex-shrink-0" />
                <span>Sync mirrors directory contents. Extraneous destination files will be deleted.</span>
              </p>
            )}
          </div>

          {/* Destination Remote & Path */}
          <div className="space-y-3">
            <label className="block text-xs font-mono uppercase tracking-wider text-subtle">
              Destination Target
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              {/* Remote select */}
              <div className="sm:col-span-5 bg-surface/50 border border-border/80 rounded-xl px-3 py-2">
                <span className="block text-[10px] font-mono text-subtle uppercase">Target Remote</span>
                <select
                  value={destRemote}
                  onChange={(e) => setDestRemote(e.target.value)}
                  className="w-full bg-transparent text-bright font-mono text-xs focus:outline-none cursor-pointer mt-1"
                >
                  {destinationRemotes.map((r) => (
                    <option key={r} value={r} className="bg-panel text-bright">
                      {r} {r === sourceRemote ? "(same remote)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Destination folder */}
              <div className="sm:col-span-7 bg-surface/50 border border-border/80 rounded-xl px-3 py-2">
                <span className="block text-[10px] font-mono text-subtle uppercase">Destination Directory / Path</span>
                <input
                  type="text"
                  value={destFolder}
                  onChange={(e) => setDestFolder(e.target.value)}
                  placeholder="e.g. Backups/Movies or leave blank for root"
                  className="w-full bg-transparent text-bright font-mono text-xs focus:outline-none placeholder-subtle/50 mt-1"
                />
              </div>
            </div>

            {/* Quick destination suggestion buttons */}
            <div className="flex items-center gap-2 pt-1 overflow-x-auto text-[11px] font-mono">
              <span className="text-subtle text-[10px] uppercase">Quick Paths:</span>
              <button
                type="button"
                onClick={() => setDestFolder("")}
                className="px-2 py-0.5 rounded bg-surface/60 hover:bg-surface border border-border/50 text-subtle hover:text-bright"
              >
                / (Root)
              </button>
              {defaultSubfolder && (
                <button
                  type="button"
                  onClick={() => setDestFolder(defaultSubfolder)}
                  className="px-2 py-0.5 rounded bg-surface/60 hover:bg-surface border border-border/50 text-subtle hover:text-bright"
                >
                  {defaultSubfolder}
                </button>
              )}
              <button
                type="button"
                onClick={() => setDestFolder("Transfers")}
                className="px-2 py-0.5 rounded bg-surface/60 hover:bg-surface border border-border/50 text-subtle hover:text-bright"
              >
                Transfers
              </button>
              <button
                type="button"
                onClick={() => setDestFolder("Backups")}
                className="px-2 py-0.5 rounded bg-surface/60 hover:bg-surface border border-border/50 text-subtle hover:text-bright"
              >
                Backups
              </button>
            </div>

            {/* Live Destination Preview */}
            <div className="p-2.5 rounded-lg bg-panel border border-border/60 flex items-center gap-2 font-mono text-xs">
              <span className="text-subtle text-[11px] uppercase">Target URI:</span>
              <span className="text-accent truncate font-semibold">{cleanDestPath}</span>
            </div>
          </div>

          {/* Advanced Settings Collapsible */}
          <div className="pt-2 border-t border-border/40">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex items-center justify-between w-full text-xs font-mono text-subtle hover:text-bright py-1"
            >
              <div className="flex items-center gap-2">
                <Sliders size={13} className="text-accent" />
                <span className="uppercase tracking-wider">Advanced Performance & Flags</span>
              </div>
              {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>

            {showAdvanced && (
              <div className="mt-3 p-4 rounded-xl bg-surface/30 border border-border/60 space-y-4 font-mono text-xs">
                {/* Parallel Transfers & Checkers */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">
                      Parallel File Streams (--transfers): <span className="text-bright font-bold">{transfers}</span>
                    </label>
                    <input
                      type="range"
                      min={1}
                      max={16}
                      step={1}
                      value={transfers}
                      onChange={(e) => setTransfers(parseInt(e.target.value, 10))}
                      className="w-full accent-accent cursor-pointer"
                    />
                    <div className="flex justify-between text-[10px] text-subtle mt-0.5">
                      <span>1</span>
                      <span>4 (default)</span>
                      <span>8</span>
                      <span>16</span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-subtle mb-1">
                      Directory Checkers (--checkers): <span className="text-bright font-bold">{checkers}</span>
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={32}
                      step={2}
                      value={checkers}
                      onChange={(e) => setCheckers(parseInt(e.target.value, 10))}
                      className="w-full accent-accent cursor-pointer"
                    />
                    <div className="flex justify-between text-[10px] text-subtle mt-0.5">
                      <span>2</span>
                      <span>8 (default)</span>
                      <span>16</span>
                      <span>32</span>
                    </div>
                  </div>
                </div>

                {/* Toggles */}
                <div className="pt-2 border-t border-border/30 space-y-2.5">
                  {/* Google Drive Server-Side Copy */}
                  <label className="flex items-center justify-between cursor-pointer p-2 rounded-lg hover:bg-panel/60 transition-colors">
                    <div className="pr-3">
                      <span className="block text-bright font-medium">Google Drive Server-Side Copy</span>
                      <span className="block text-[11px] text-subtle">
                        Instant zero-bandwidth copy when transferring within Google Drive
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={driveServerSide}
                      onChange={(e) => setDriveServerSide(e.target.checked)}
                      className="w-4 h-4 rounded accent-accent cursor-pointer"
                    />
                  </label>

                  {/* Dry Run */}
                  <label className="flex items-center justify-between cursor-pointer p-2 rounded-lg hover:bg-panel/60 transition-colors">
                    <div className="pr-3">
                      <span className="block text-amber-400 font-medium">Dry Run Simulation (--dry-run)</span>
                      <span className="block text-[11px] text-subtle">
                        Test and verify transfer logs on Kaggle without copying or deleting files
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={dryRun}
                      onChange={(e) => setDryRun(e.target.checked)}
                      className="w-4 h-4 rounded accent-amber-400 cursor-pointer"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2.5">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold font-body">Dispatch failed</p>
                <p className="font-mono text-[11px]">{errorMsg}</p>
              </div>
            </div>
          )}

          {/* Kaggle Account Banner */}
          {kaggleUsername ? (
            <div className="p-3 rounded-xl bg-surface/50 border border-border/50 flex items-center justify-between text-xs font-mono">
              <div className="flex items-center gap-2 text-subtle">
                <CheckCircle2 size={14} className="text-teal" />
                <span>Connected as <strong className="text-bright">@{kaggleUsername}</strong></span>
              </div>
              <span className="text-[11px] text-subtle">Kaggle Cloud Worker</span>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs flex items-center gap-2">
              <AlertCircle size={15} className="flex-shrink-0" />
              <span>Kaggle credentials not configured. Please set them up in Settings.</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-border/60 bg-surface/40 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="px-4 py-2 rounded-xl bg-surface hover:bg-surface/80 text-subtle hover:text-bright border border-border text-xs font-body transition-all"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-accent to-accent-hover text-void font-body text-xs font-bold shadow-lg hover:shadow-accent/20 flex items-center gap-2 transition-all disabled:opacity-50"
          >
            {isSubmitting ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>Dispatching to Kaggle...</span>
              </>
            ) : (
              <>
                <Zap size={14} />
                <span>
                  {dryRun
                    ? "Run Dry Run Simulation"
                    : `Execute Cloud ${operation.toUpperCase()}`}
                </span>
              </>
            )}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
