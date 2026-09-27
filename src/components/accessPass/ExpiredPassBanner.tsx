import { useState } from "react";
import { AlertTriangle, Trash2, Loader2, Clock } from "lucide-react";
import { useAppStore, type Library } from "../../store/appStore";
import { removeSharedPass } from "../../lib/accessPass";
import { useToastStore } from "../../store/toastStore";

type Props = {
  library?: Library;
};

export function ExpiredPassBanner({ library }: Props) {
  const { libraries } = useAppStore();
  const addToast = useToastStore((s) => s.addToast);
  const [isRemoving, setIsRemoving] = useState(false);

  // If a specific library is provided, check if it is expired.
  // Otherwise, find any expired shared libraries.
  const expiredLibs = library
    ? library.isSharedPass && (library.isExpired || (library.expiresAt && Date.now() >= library.expiresAt))
      ? [library]
      : []
    : libraries.filter(
        (l) =>
          l.isSharedPass &&
          (l.isExpired || (l.expiresAt && Date.now() >= l.expiresAt))
      );

  if (expiredLibs.length === 0) return null;

  const target = expiredLibs[0];
  const passId = target.passId || "";

  const handleRemove = async () => {
    if (!passId) return;
    setIsRemoving(true);
    try {
      await removeSharedPass(passId);
      addToast("Cleaned up scoped remotes and cached metadata.", "info");
    } catch (err) {
      addToast(`Removal error: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setIsRemoving(false);
    }
  };

  const formattedDate = target.expiresAt
    ? new Date(target.expiresAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "Recently";

  return (
    <div className="mx-6 my-4 p-4 rounded-xl bg-danger/10 border border-danger/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-lg bg-danger/20 text-danger flex-shrink-0 mt-0.5 sm:mt-0">
          <AlertTriangle size={18} />
        </div>
        <div>
          <h4 className="font-display text-sm text-bright tracking-wide">
            SHARED ACCESS PASS EXPIRED
          </h4>
          <p className="font-body text-xs text-subtle mt-0.5">
            Access to <span className="text-text font-medium">{target.name}</span> granted by{" "}
            <span className="text-text font-medium">{target.grantorLabel || "host"}</span> expired on {formattedDate}.
            Streaming has been severed.
          </p>
        </div>
      </div>

      <button
        onClick={handleRemove}
        disabled={isRemoving}
        className="flex items-center gap-2 px-4 py-2 rounded-lg bg-danger text-white hover:bg-danger/80 font-body text-xs font-semibold transition-colors disabled:opacity-50 flex-shrink-0 shadow-sm"
      >
        {isRemoving ? (
          <Loader2 size={14} className="animate-spin" />
        ) : (
          <Trash2 size={14} />
        )}
        <span>Remove Expired Library (1-Click)</span>
      </button>
    </div>
  );
}
