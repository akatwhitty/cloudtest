import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import {
  X, UploadCloud, Folder, FileImage, Shield, HardDrive,
  CheckCircle2, AlertCircle, Loader2, Lock, Trash2, ArrowRight,
  Layers, Sparkles, Image as ImageIcon
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import {
  useAppStore,
  type PhotoGallery,
  type GalleryPhoto,
  type PhotoStorageMode,
} from "../../store/appStore";
import {
  pickPhotoFiles,
  pickPhotoFolder,
  listLocalImageFiles,
  readLocalFileBytes,
  rcloneUploadBytes,
  rcloneMkdir,
  saveCachedVaultPhoto,
} from "../../lib/tauri";
import { compressImageToVault } from "../../lib/imageCompress";
import { encryptBytes } from "../../lib/crypto";
import { verifyPin, getSessionPin, setSessionPin, PUBLIC_VAULT_KEY } from "../../lib/pin";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  targetGalleryId?: string;
  initialIsAdult?: boolean;
};

export function PhotoUploadModal({ isOpen, onClose, targetGalleryId, initialIsAdult }: Props) {
  const {
    remotes,
    rcloneConfigPath,
    adultSettings,
    galleries,
    upsertGallery,
    localStorageCapMb,
  } = useAppStore();

  const existingGallery = targetGalleryId ? galleries[targetGalleryId] : undefined;

  const [galleryTitle, setGalleryTitle] = useState(existingGallery ? existingGallery.title : "");
  const [description, setDescription] = useState(existingGallery?.description || "");
  const [isAdult, setIsAdult] = useState(existingGallery ? existingGallery.isAdult : (initialIsAdult || false));
  const [adultPin, setAdultPin] = useState("");
  const [storageMode, setStorageMode] = useState<PhotoStorageMode>(
    existingGallery?.storageMode || "compressed"
  );
  const [selectedRemote, setSelectedRemote] = useState(
    existingGallery?.remoteName || (remotes.length > 0 ? remotes[0].name : "")
  );

  const [filePaths, setFilePaths] = useState<string[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [currentStep, setCurrentStep] = useState<string>("");
  const [processedCount, setProcessedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (existingGallery) {
      setGalleryTitle(existingGallery.title);
      setDescription(existingGallery.description || "");
      setIsAdult(existingGallery.isAdult);
      if (existingGallery.storageMode) setStorageMode(existingGallery.storageMode);
      if (existingGallery.remoteName) setSelectedRemote(existingGallery.remoteName);
    } else if (initialIsAdult !== undefined) {
      setIsAdult(initialIsAdult);
    }
  }, [existingGallery, initialIsAdult]);

  if (!isOpen) return null;

  const handlePickFiles = async () => {
    try {
      const selected = await pickPhotoFiles();
      if (selected && selected.length > 0) {
        setFilePaths((prev) => Array.from(new Set([...prev, ...selected])));
        setErrorMsg("");
      }
    } catch (err: any) {
      setErrorMsg("Failed to pick files: " + err.message);
    }
  };

  const handlePickFolder = async () => {
    try {
      const folder = await pickPhotoFolder();
      if (folder) {
        const images = await listLocalImageFiles(folder);
        if (images.length === 0) {
          setErrorMsg("No supported image files found in the selected folder.");
          return;
        }
        setFilePaths((prev) => Array.from(new Set([...prev, ...images])));
        setErrorMsg("");
        if (!galleryTitle) {
          const folderName = folder.split("/").filter(Boolean).pop() || "Gallery";
          setGalleryTitle(folderName);
        }
      }
    } catch (err: any) {
      setErrorMsg("Failed to scan folder: " + err.message);
    }
  };

  const handleRemoveFile = (index: number) => {
    setFilePaths((prev) => prev.filter((_, i) => i !== index));
  };

  const handleStartUpload = async () => {
    if (filePaths.length === 0) {
      setErrorMsg("Please select at least one photo to upload.");
      return;
    }
    if (!selectedRemote) {
      setErrorMsg("Please select a target cloud remote to store your photo vault.");
      return;
    }
    if (!rcloneConfigPath) {
      setErrorMsg("Rclone configuration path is missing. Please check Settings.");
      return;
    }

    const cleanTitle = galleryTitle.trim() || "Untitled Gallery";

    // Determine encryption key
    let encPin = PUBLIC_VAULT_KEY;
    if (isAdult) {
      if (adultSettings.pinEnabled) {
        const candidatePin = adultPin || getSessionPin();
        if (!candidatePin) {
          setErrorMsg("Please enter your Adult Vault PIN to encrypt adult photos.");
          return;
        }
        const ok = await verifyPin(candidatePin, adultSettings.pinHash);
        if (!ok) {
          setErrorMsg("Incorrect Adult PIN. Encryption key verification failed.");
          return;
        }
        setSessionPin(candidatePin);
        encPin = candidatePin;
      } else {
        encPin = "rcloneflix-adult-vault-standard";
      }
    }

    setIsUploading(true);
    setErrorMsg("");
    setTotalCount(filePaths.length);
    setProcessedCount(0);

    const uploadedPhotos: GalleryPhoto[] = existingGallery ? [...existingGallery.photos] : [];
    const galleryId = existingGallery ? existingGallery.id : `gal-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const remoteBaseDir = `${selectedRemote}:Photos/${cleanTitle}`;

    // Retry helper with exponential backoff
    const uploadWithRetry = async <T,>(task: () => Promise<T>, retries = 3, initialDelay = 400): Promise<T> => {
      let attempt = 0;
      while (true) {
        try {
          return await task();
        } catch (err) {
          attempt++;
          if (attempt >= retries) throw err;
          const delay = initialDelay * Math.pow(2, attempt - 1);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    };

    // Pre-create remote folders once up front
    try {
      if (storageMode === "both" || storageMode === "compressed") {
        await rcloneMkdir(rcloneConfigPath, `${remoteBaseDir}/previews`).catch(() => {});
      }
      if (storageMode === "both" || storageMode === "original") {
        await rcloneMkdir(rcloneConfigPath, `${remoteBaseDir}/originals`).catch(() => {});
      }
    } catch (e) {
      console.warn("Folder preparation warning:", e);
    }

    const failedFiles: string[] = [];

    for (let i = 0; i < filePaths.length; i++) {
      const filePath = filePaths[i];
      const filename = filePath.split("/").filter(Boolean).pop() || `photo_${i + 1}.jpg`;
      const baseName = filename.substring(0, filename.lastIndexOf(".")) || filename;
      const photoId = `pho-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
      setProcessedCount(i + 1);

      try {
        let remotePreviewPath: string | undefined = undefined;
        let remoteOriginalPath: string | undefined = undefined;
        let compWidth = 1400;
        let compHeight = 900;
        let compressedBytesLen = 0;
        let originalBytesLen = 0;

        // 1. Handle Compressed WebP Preview (for 'compressed' or 'both')
        if (storageMode === "compressed" || storageMode === "both") {
          setCurrentStep(`Compressing ${filename} (< 95 KB WebP)...`);
          let compressedBytes: Uint8Array;

          try {
            const res = await invoke<{ bytes: number[]; width: number; height: number }>(
              "compress_photo_vault",
              { filePath }
            );
            compressedBytes = new Uint8Array(res.bytes);
            compWidth = res.width;
            compHeight = res.height;
          } catch (err) {
            console.warn("Native compression failed, falling back to canvas:", err);
            const fileBytes = await readLocalFileBytes(filePath);
            const blob = new Blob([fileBytes as any]);
            const comp = await compressImageToVault(blob);
            compressedBytes = comp.bytes;
            compWidth = comp.width;
            compHeight = comp.height;
          }

          compressedBytesLen = compressedBytes.byteLength;

          // Encrypt preview bytes
          setCurrentStep(`Encrypting preview ${filename} (AES-256-GCM)...`);
          const encryptedPreview = await encryptBytes(compressedBytes, encPin);

          // Upload preview
          const destPreview = storageMode === "both"
            ? `${remoteBaseDir}/previews/${baseName}.webp.enc`
            : `${remoteBaseDir}/${baseName}.webp.enc`;

          setCurrentStep(`Uploading preview to ${selectedRemote}...`);
          await uploadWithRetry(() => rcloneUploadBytes(rcloneConfigPath, destPreview, encryptedPreview));
          remotePreviewPath = destPreview;

          // Cache locally
          saveCachedVaultPhoto(photoId, encryptedPreview, localStorageCapMb).catch(() => {});
        }

        // 2. Handle Original (for 'original' or 'both')
        if (storageMode === "original" || storageMode === "both") {
          setCurrentStep(`Reading original ${filename}...`);
          const origBytes = await readLocalFileBytes(filePath);
          originalBytesLen = origBytes.length;

          setCurrentStep(`Encrypting original ${filename} (AES-256-GCM)...`);
          const encryptedOrig = await encryptBytes(origBytes, encPin);

          const destOrig = storageMode === "both"
            ? `${remoteBaseDir}/originals/${filename}.enc`
            : `${remoteBaseDir}/${filename}.enc`;

          setCurrentStep(`Uploading original to ${selectedRemote}...`);
          await uploadWithRetry(() => rcloneUploadBytes(rcloneConfigPath, destOrig, encryptedOrig));
          remoteOriginalPath = destOrig;

          if (storageMode === "original") {
            saveCachedVaultPhoto(photoId, encryptedOrig, localStorageCapMb).catch(() => {});
          }
        }

        uploadedPhotos.push({
          id: photoId,
          remotePreviewPath,
          remoteOriginalPath,
          remotePath: remotePreviewPath || remoteOriginalPath,
          storageMode,
          filename,
          sizeBytes: compressedBytesLen > 0 ? compressedBytesLen : originalBytesLen,
          originalSizeBytes: originalBytesLen > 0 ? originalBytesLen : undefined,
          width: compWidth,
          height: compHeight,
          isAdult,
          uploadedAt: Date.now(),
        });

        // Pacing delay between items to avoid provider WebDAV rate limiting
        if (i < filePaths.length - 1) {
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (itemErr: any) {
        console.error(`Failed to upload photo ${filename}:`, itemErr);
        failedFiles.push(filename);
      }
    }

    if (uploadedPhotos.length > 0) {
      // Save Gallery
      const newGallery: PhotoGallery = {
        id: galleryId,
        title: cleanTitle,
        description: description.trim() || undefined,
        coverPhotoId: uploadedPhotos[0]?.id,
        isAdult,
        photos: uploadedPhotos,
        storageMode,
        remoteName: selectedRemote,
        remotePath: remoteBaseDir,
        createdAt: existingGallery ? existingGallery.createdAt : Date.now(),
        updatedAt: Date.now(),
      };

      upsertGallery(newGallery);
    }

    if (failedFiles.length > 0) {
      setErrorMsg(
        `Uploaded ${uploadedPhotos.length} photo(s). ${failedFiles.length} file(s) failed: ${failedFiles.join(", ")}`
      );
      setIsUploading(false);
    } else {
      setIsUploading(false);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 bg-void/90 backdrop-blur-md flex items-center justify-center z-50 p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-surface border border-border rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent">
              <UploadCloud size={20} />
            </div>
            <div>
              <h2 className="font-display text-2xl text-bright tracking-wide">
                {existingGallery ? "ADD PHOTOS TO VAULT" : "NEW ENCRYPTED PHOTO VAULT"}
              </h2>
              <p className="text-subtle font-body text-xs">
                Zero-Knowledge AES-256-GCM Encrypted Cloud Photo Vault
              </p>
            </div>
          </div>
          {!isUploading && (
            <button
              onClick={onClose}
              className="p-2 rounded-lg text-subtle hover:text-text hover:bg-panel transition-all"
            >
              <X size={18} />
            </button>
          )}
        </div>

        {/* Form Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-danger/10 border border-danger/20 flex items-center gap-3 text-danger text-sm font-body">
              <AlertCircle size={18} className="flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isUploading ? (
            <div className="py-12 flex flex-col items-center text-center space-y-5">
              <div className="relative">
                <Loader2 size={56} className="text-accent animate-spin" />
                <div className="absolute inset-0 flex items-center justify-center text-bright font-mono text-xs font-bold">
                  {totalCount > 0 ? Math.round((processedCount / totalCount) * 100) : 0}%
                </div>
              </div>
              <div className="space-y-1">
                <h3 className="font-display text-2xl text-bright tracking-wide">
                  ENCRYPTING & VAULTING PHOTOS
                </h3>
                <p className="text-subtle font-body text-sm">
                  {processedCount} of {totalCount} completed
                </p>
                <p className="text-accent font-mono text-xs animate-pulse">
                  {currentStep}
                </p>
              </div>

              {/* Progress bar */}
              <div className="w-full max-w-md h-2 bg-panel rounded-full overflow-hidden border border-border">
                <div
                  className="h-full bg-accent transition-all duration-300 ease-out"
                  style={{ width: `${totalCount > 0 ? (processedCount / totalCount) * 100 : 0}%` }}
                />
              </div>
            </div>
          ) : (
            <>
              {/* Gallery Title & Description */}
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-body uppercase tracking-wider text-subtle mb-1.5">
                    Gallery Title
                  </label>
                  <input
                    type="text"
                    value={galleryTitle}
                    onChange={(e) => setGalleryTitle(e.target.value)}
                    placeholder="e.g. Summer Vacation, Family Vault, Portfolio"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-panel border border-border text-bright placeholder-subtle/50 text-sm font-body focus:outline-none focus:border-accent transition-all"
                  />
                </div>

                <div>
                  <label className="block text-xs font-body uppercase tracking-wider text-subtle mb-1.5">
                    Description (Optional)
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional notes or context"
                    className="w-full px-3.5 py-2 rounded-xl bg-panel border border-border text-bright placeholder-subtle/50 text-sm font-body focus:outline-none focus:border-accent transition-all"
                  />
                </div>
              </div>

              {/* Classification Toggle (Adult vs Public) */}
              <div className="p-4 rounded-xl bg-panel/60 border border-border space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Shield size={18} className={isAdult ? "text-danger" : "text-subtle"} />
                    <div>
                      <div className="text-bright font-body text-sm font-medium">
                        Adult / Sensitive Vault Item
                      </div>
                      <div className="text-subtle font-body text-xs">
                        {isAdult
                          ? "Protected with your Adult PIN. Hidden when 'Hide Adult' is enabled."
                          : "Standard photos gallery, visible in public vault."}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsAdult(!isAdult)}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${
                      isAdult ? "bg-danger" : "bg-muted"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-bright transition-transform ${
                        isAdult ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                {isAdult && adultSettings.pinEnabled && !getSessionPin() && (
                  <div className="pt-2 border-t border-border/50">
                    <label className="block text-xs font-body text-danger mb-1.5 flex items-center gap-1.5">
                      <Lock size={12} /> Enter Adult PIN to authorize & derive encryption key:
                    </label>
                    <input
                      type="password"
                      maxLength={adultSettings.pinLength}
                      value={adultPin}
                      onChange={(e) => setAdultPin(e.target.value)}
                      placeholder={`${adultSettings.pinLength}-digit PIN`}
                      className="w-48 px-3 py-1.5 rounded-lg bg-surface border border-danger/40 text-bright text-center tracking-widest font-mono text-sm focus:outline-none focus:border-danger"
                    />
                  </div>
                )}
              </div>

              {/* Storage Quality Mode 3-Way Choice */}
              <div className="p-4 rounded-xl bg-panel/60 border border-border space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-bright font-body text-sm font-medium">
                    <Layers size={16} className="text-teal" />
                    Storage Quality & Cloud Mode
                  </div>
                  <span className="text-[11px] font-mono text-subtle">
                    Unified Remote Backend
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
                  {[
                    {
                      id: "both",
                      label: "Both (Recommended)",
                      desc: "Original archival in originals/ + optimized WebP in previews/ for snappy grids.",
                      icon: Sparkles,
                    },
                    {
                      id: "compressed",
                      label: "Compressed WebP",
                      desc: "Fastest cloud sync & minimal bandwidth. Auto-optimized < 95 KB WebP.",
                      icon: FileImage,
                    },
                    {
                      id: "original",
                      label: "Original Quality",
                      desc: "Full lossless uncompressed RAW/JPEG/PNG preserved in vault.",
                      icon: ImageIcon,
                    },
                  ].map((opt) => {
                    const Icon = opt.icon;
                    const isSelected = storageMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStorageMode(opt.id as PhotoStorageMode)}
                        className={`p-3 rounded-xl border text-left flex flex-col justify-between transition-all ${
                          isSelected
                            ? "bg-accent/10 border-accent text-bright shadow-sm"
                            : "bg-panel border-border text-subtle hover:text-text hover:border-muted"
                        }`}
                      >
                        <div className="font-body text-xs font-semibold mb-1 flex items-center justify-between">
                          <span className="flex items-center gap-1.5">
                            <Icon size={13} className={isSelected ? "text-accent" : "text-subtle"} />
                            {opt.label}
                          </span>
                          {isSelected && <CheckCircle2 size={14} className="text-accent flex-shrink-0" />}
                        </div>
                        <div className="text-[11px] font-body text-subtle leading-tight">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Target Remote Selection */}
                <div className="pt-2 border-t border-border/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <HardDrive size={13} className="text-accent" />
                    <span className="text-xs font-body text-subtle">Target Cloud Remote:</span>
                    {remotes.length > 0 ? (
                      <select
                        value={selectedRemote}
                        onChange={(e) => setSelectedRemote(e.target.value)}
                        className="px-3 py-1.5 rounded-lg bg-surface border border-border text-bright text-xs font-body focus:outline-none focus:border-accent"
                      >
                        {remotes.map((r) => (
                          <option key={r.name} value={r.name}>
                            {r.name} ({r.type})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-xs font-body text-danger">
                        No remotes found in rclone config.
                      </span>
                    )}
                  </div>

                  <span className="text-[11px] font-mono text-subtle truncate">
                    {selectedRemote ? `${selectedRemote}:Photos/${galleryTitle || "Gallery"}` : ""}
                  </span>
                </div>
              </div>

              {/* Photo Selection Area */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-body uppercase tracking-wider text-subtle">
                    Selected Photos ({filePaths.length})
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePickFiles}
                      className="px-3 py-1.5 rounded-lg bg-panel hover:bg-muted text-bright border border-border text-xs font-body flex items-center gap-1.5 transition-all"
                    >
                      <FileImage size={13} /> Select Files
                    </button>
                    <button
                      type="button"
                      onClick={handlePickFolder}
                      className="px-3 py-1.5 rounded-lg bg-panel hover:bg-muted text-bright border border-border text-xs font-body flex items-center gap-1.5 transition-all"
                    >
                      <Folder size={13} /> Select Folder
                    </button>
                  </div>
                </div>

                {filePaths.length === 0 ? (
                  <div
                    onClick={handlePickFiles}
                    className="p-8 rounded-xl border-2 border-dashed border-border hover:border-accent/40 bg-panel/30 cursor-pointer flex flex-col items-center justify-center text-center group transition-all"
                  >
                    <UploadCloud size={32} className="text-subtle group-hover:text-accent mb-2 transition-colors" />
                    <p className="font-body text-sm text-bright font-medium">
                      Click to choose photos or a folder
                    </p>
                    <p className="font-body text-xs text-subtle mt-0.5">
                      Supports JPG, PNG, WebP, AVIF, HEIC, RAW • Client-side Zero-Knowledge AES-256-GCM
                    </p>
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto rounded-xl bg-panel border border-border p-2 divide-y divide-border/40">
                    {filePaths.map((path, idx) => {
                      const name = path.split("/").filter(Boolean).pop() || path;
                      return (
                        <div key={idx} className="py-1.5 px-2 flex items-center justify-between text-xs font-body group">
                          <span className="text-bright truncate max-w-[80%]">{name}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveFile(idx)}
                            className="text-subtle hover:text-danger opacity-0 group-hover:opacity-100 transition-opacity p-1"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        {!isUploading && (
          <div className="px-6 py-4 border-t border-border flex items-center justify-between bg-panel/40">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-subtle hover:text-text font-body text-sm transition-all"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleStartUpload}
              disabled={filePaths.length === 0 || !selectedRemote}
              className="px-6 py-2.5 rounded-xl bg-accent hover:bg-accent-glow text-void font-body text-sm font-semibold flex items-center gap-2 transition-all disabled:opacity-50 shadow-accent-glow"
            >
              <span>Encrypt & Vault ({filePaths.length})</span>
              <ArrowRight size={16} />
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}
