import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  Share2,
  ShieldCheck,
  Clock,
  HardDrive,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Download,
  Zap,
  Lock,
} from "lucide-react";
import {
  useAppStore,
  type AccessPassDuration,
} from "../../store/appStore";
import {
  exportAccessPass,
  formatDuration,
} from "../../lib/accessPass";
import { useToastStore } from "../../store/toastStore";

type Props = {
  isOpen: boolean;
  onClose: () => void;
};

export function CreateAccessPassModal({ isOpen, onClose }: Props) {
  const { libraries, mediaItems } = useAppStore();
  const addToast = useToastStore((s) => s.addToast);

  // Available local libraries (exclude any already-shared passes)
  const ownLibraries = libraries.filter((l) => !l.isSharedPass);

  const [selectedLibIds, setSelectedLibIds] = useState<string[]>(
    ownLibraries.length > 0 ? [ownLibraries[0].id] : []
  );
  const [duration, setDuration] = useState<AccessPassDuration>("7d");
  const [label, setLabel] = useState("");
  const [grantorLnurl, setGrantorLnurl] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [generatedPassId, setGeneratedPassId] = useState<string | null>(null);

  if (!isOpen) return null;

  const toggleLibrary = (id: string) => {
    setSelectedLibIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleGenerate = async () => {
    if (selectedLibIds.length === 0) {
      addToast("Please select at least one library to share.", "error");
      return;
    }

    setIsGenerating(true);
    setStatusMsg("Preparing cloud snapshot & extracting scoped remotes...");

    try {
      const res = await exportAccessPass({
        label: label.trim() || "Shared Library",
        duration,
        libraryIds: selectedLibIds,
        grantorLnurl: grantorLnurl.trim() || undefined,
      });

      setGeneratedPassId(res.passId);
      addToast(`Exported pass with ${formatDuration(duration)} duration.`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Export failed: ${msg}`, "error");
    } finally {
      setIsGenerating(false);
      setStatusMsg("");
    }
  };

  const resetAndClose = () => {
    setGeneratedPassId(null);
    setStatusMsg("");
    onClose();
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-void/80 backdrop-blur-sm">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          transition={{ duration: 0.2 }}
          className="relative w-full max-w-xl bg-surface border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-panel/60">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-accent/10 text-accent border border-accent/20">
                <Share2 size={20} />
              </div>
              <div>
                <h2 className="font-display text-lg text-bright tracking-wide">
                  CREATE RCLONEFLIX ACCESS PASS
                </h2>
                <p className="font-body text-xs text-subtle">
                  Encrypted serverless 1-click sharing pass (.rflix)
                </p>
              </div>
            </div>
            <button
              onClick={resetAndClose}
              className="text-subtle hover:text-text p-1.5 rounded-lg hover:bg-white/5 transition-colors"
            >
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {generatedPassId ? (
              <div className="space-y-5 text-center py-4">
                <div className="w-16 h-16 rounded-full bg-teal/10 border border-teal/20 text-teal flex items-center justify-center mx-auto">
                  <CheckCircle2 size={36} />
                </div>
                <div>
                  <h3 className="font-display text-xl text-bright">
                    ACCESS PASS READY!
                  </h3>
                  <p className="font-body text-sm text-subtle mt-1 max-w-md mx-auto">
                    Your single-use encrypted <span className="text-text font-mono">.rflix</span> pass has been created and saved to your device.
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-panel/70 border border-border text-left space-y-2 max-w-md mx-auto font-body text-xs">
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span className="text-subtle">Pass ID:</span>
                    <span className="text-bright font-mono">{generatedPassId}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span className="text-subtle">Validity Duration:</span>
                    <span className="text-bright font-semibold">{formatDuration(duration)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span className="text-subtle">Shared Libraries:</span>
                    <span className="text-bright">{selectedLibIds.length} libraries</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-subtle">Single-Use Status:</span>
                    <span className="text-teal font-medium">Unclaimed (Awaiting Recipient)</span>
                  </div>
                </div>

                <div className="p-3 bg-accent/5 border border-accent/20 rounded-lg text-left max-w-md mx-auto">
                  <p className="font-body text-xs text-subtle leading-relaxed">
                    <span className="text-accent font-semibold">Instructions for your friend:</span> Send them the downloaded <span className="text-text font-mono">.rflix</span> file. They can simply open RcloneFlix and click <span className="text-text font-semibold">"Import Access Pass"</span> or drop the file into the app to start streaming immediately with zero passwords or technical setup!
                  </p>
                </div>

                <button
                  onClick={resetAndClose}
                  className="w-full py-2.5 rounded-lg bg-accent text-void font-body text-sm font-semibold hover:bg-accent-hover transition-colors shadow-accent-glow"
                >
                  Done
                </button>
              </div>
            ) : (
              <>
                {/* Security Highlights Banner */}
                <div className="p-3 rounded-lg bg-panel/70 border border-border flex items-start gap-3">
                  <ShieldCheck size={18} className="text-teal flex-shrink-0 mt-0.5" />
                  <div className="font-body text-xs text-subtle space-y-1">
                    <p>
                      <span className="text-bright font-medium">Serverless Direct-to-Cloud:</span> Your friend streams directly from your cloud provider (OpenDrive, Debrid, WebDAV). Your computer stays offline and your home IP is never exposed.
                    </p>
                    <p>
                      <span className="text-bright font-medium">Scoped Isolation:</span> Only the remotes required for the selected libraries are packaged. All other private remotes and master passwords are stripped.
                    </p>
                  </div>
                </div>

                {/* Library Selection */}
                <div className="space-y-2">
                  <label className="block font-body text-xs font-semibold text-bright uppercase tracking-wider">
                    Select Libraries to Share
                  </label>
                  {ownLibraries.length === 0 ? (
                    <div className="p-4 rounded-lg bg-panel/40 border border-border text-center">
                      <p className="font-body text-xs text-subtle">
                        No libraries configured yet. Please configure a library first.
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                      {ownLibraries.map((lib) => {
                        const count = Object.values(mediaItems).filter(
                          (m) => m.libraryId === lib.id
                        ).length;
                        const isSelected = selectedLibIds.includes(lib.id);

                        return (
                          <div
                            key={lib.id}
                            onClick={() => toggleLibrary(lib.id)}
                            className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all ${
                              isSelected
                                ? "bg-accent/10 border-accent text-bright"
                                : "bg-panel/40 border-border text-subtle hover:text-text hover:bg-panel/60"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="accent-accent w-4 h-4 rounded cursor-pointer"
                            />
                            <div className="truncate flex-1">
                              <div className="font-body text-xs font-medium truncate text-bright">
                                {lib.name}
                              </div>
                              <div className="font-body text-[11px] text-subtle flex items-center gap-1.5 mt-0.5">
                                <span className="capitalize">{lib.type}</span>
                                <span>·</span>
                                <span>{count} items</span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Pass Duration */}
                <div className="space-y-2">
                  <label className="block font-body text-xs font-semibold text-bright uppercase tracking-wider flex items-center justify-between">
                    <span>Access Duration</span>
                    <span className="font-normal normal-case text-subtle text-[11px]">
                      Starts at recipient's first import
                    </span>
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(["1d", "7d", "60d", "lifetime"] as AccessPassDuration[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDuration(d)}
                        className={`py-2 px-3 rounded-lg border font-body text-xs font-medium transition-all ${
                          duration === d
                            ? "bg-accent text-void border-accent shadow-sm"
                            : "bg-panel/40 border-border text-subtle hover:text-text hover:bg-panel/60"
                        }`}
                      >
                        {formatDuration(d)}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Optional Label */}
                <div className="space-y-1.5">
                  <label className="block font-body text-xs font-semibold text-bright uppercase tracking-wider">
                    Pass Label / Friend's Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. For Alice / Ashim's Shared Library"
                    className="w-full px-3 py-2 bg-panel border border-border rounded-lg font-body text-xs text-bright placeholder:text-subtle/50 focus:outline-none focus:border-accent"
                  />
                </div>

                {/* Optional LNURL Tipping */}
                <div className="space-y-1.5">
                  <label className="block font-body text-xs font-semibold text-bright uppercase tracking-wider flex items-center gap-1.5">
                    <Zap size={13} className="text-yellow-400" />
                    <span>Lightning Tip Address (Optional)</span>
                  </label>
                  <input
                    type="text"
                    value={grantorLnurl}
                    onChange={(e) => setGrantorLnurl(e.target.value)}
                    placeholder="e.g. yourname@getalby.com or LNURL..."
                    className="w-full px-3 py-2 bg-panel border border-border rounded-lg font-body text-xs text-bright placeholder:text-subtle/50 focus:outline-none focus:border-accent"
                  />
                  <p className="font-body text-[11px] text-subtle">
                    Allows your friend to send media requests or support you with $1+ tips directly in their app.
                  </p>
                </div>

                {/* Action button */}
                <div className="pt-2">
                  <button
                    onClick={handleGenerate}
                    disabled={isGenerating || selectedLibIds.length === 0}
                    className="w-full py-2.5 rounded-lg bg-accent text-void font-body text-sm font-semibold hover:bg-accent-hover transition-colors shadow-accent-glow disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {isGenerating ? (
                      <>
                        <Loader2 size={16} className="animate-spin" />
                        <span>{statusMsg || "Generating Pass..."}</span>
                      </>
                    ) : (
                      <>
                        <Download size={16} />
                        <span>Generate & Export .rflix Pass</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
