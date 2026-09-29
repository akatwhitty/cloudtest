import { useState, useEffect, useMemo } from "react";
import {
  Folder, Lock, RefreshCw, Key, Shield, AlertCircle, Play,
  Trash2, Plus, Edit2, X, Cloud, EyeOff, Save, Check, HardDrive, Share2, Compass,
  Zap, ExternalLink, Loader2, Radio, Tv, Wifi, Copy, Cast, Globe,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import {
  startDlnaServer,
  stopDlnaServer,
  getDlnaStatus,
  getTailscaleStatus,
  getTailscaleRoutes,
  setTailscaleServe,
  setTailscaleFunnel,
  resetTailscaleRoutes,
  type DlnaStatus,
  type TailscaleStatusResult,
  type TailscaleRoute,
} from "../lib/dlna";
import { useCastStore, type CastDevice } from "../lib/cast";
import {
  useAppStore,
  isLocalPath,
  type Library,
  type LibraryType,
  type RcloneRemote,
} from "../store/appStore";
import { useToastStore } from "../store/toastStore";
import { hashPin } from "../lib/pin";
import { getLogPath, readLogTail } from "../lib/log";
import { backupToRemote, restoreFromRemote, BACKUP_FILE } from "../lib/rcloneSync";
import { artworkCacheStats, clearArtworkCache } from "../lib/artwork";
import { RemoteBrowser } from "../components/common/RemoteBrowser";
import { pickLocalFolder, vaultPhotoCacheStats, clearVaultPhotoCache, rcloneCreateCryptRemote, rcloneCreateWebdavRemote, pickRcloneConfig, parseRcloneConfig } from "../lib/tauri";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { scanLibrary } from "../lib/scanner";
import { CreateAccessPassModal } from "../components/accessPass/CreateAccessPassModal";
import { ImportAccessPassModal } from "../components/accessPass/ImportAccessPassModal";
import { removeSharedPass, revokeIssuedPass, formatDuration, syncIssuedPasses } from "../lib/accessPass";
import { refreshTraktDiscovery } from "../lib/trakt";
import { refreshSimklDiscovery } from "../lib/simkl";
import {
  testKaggleConnection,
  loadKaggleCredentials,
  importKaggleJson,
  useCloudTranscodeStore,
} from "../lib/kaggleTranscode";

type SettingsSection = "libraries" | "passes" | "apikeys" | "playback" | "adult" | "sync" | "diagnostics" | "trakt" | "transcoder" | "dlna";

const LIBRARY_TYPES: { value: LibraryType; label: string }[] = [
  { value: "movies", label: "Movies" },
  { value: "tv", label: "TV Shows" },
  { value: "music", label: "Music" },
  { value: "audiobooks", label: "Audiobooks" },
  { value: "books", label: "Books (EPUB/PDF)" },
  { value: "adult", label: "Adult Content" },
  { value: "photos", label: "Photos" },
];

export function SettingsPage() {
  const {
    tmdbApiKey,
    thePornDbApiKey,
    googleClientId,
    rcloneConfigPath,
    libraries,
    remotes,
    syncState,
    scanState,
    adultSettings,
    playback,
    localStorageCapMb,
    setLocalStorageCapMb,
    artworkRemoteMirrorEnabled,
    setArtworkRemoteMirrorEnabled,
    setPlaybackSettings,
    setTmdbApiKey,
    setThePornDbApiKey,
    setGoogleClientId,
    addLibrary,
    removeLibrary,
    updateLibrary,
    setAdultPin,
    setAdultHidden,
    clearAdultPin,
    issuedPasses,
    removeIssuedPass,
    traktSettings,
    setTraktSettings,
    kaggleUsername,
    kaggleKey,
    setKaggleUsername,
    setKaggleKey,
    setRcloneConfigPath,
    setRemotes,
    setRcloneConfigContent,
  } = useAppStore();

  const [section, setSection] = useState<SettingsSection>("libraries");
  const [version, setVersion] = useState("");

  // Access Pass modals
  const [showCreatePassModal, setShowCreatePassModal] = useState(false);
  const [showImportPassModal, setShowImportPassModal] = useState(false);

  // Form states
  const [tmdbInput, setTmdbInput] = useState(tmdbApiKey);
  const [pornDbInput, setPornDbInput] = useState(thePornDbApiKey);
  const [savedApiKeys, setSavedApiKeys] = useState(false);

  // Kaggle Transcoder states
  const [kaggleUserInput, setKaggleUserInput] = useState(kaggleUsername);
  const [kaggleKeyInput, setKaggleKeyInput] = useState(kaggleKey);
  const [savedKaggle, setSavedKaggle] = useState(false);
  const [testingKaggle, setTestingKaggle] = useState(false);
  const [kaggleTestResult, setKaggleTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [syncingPasses, setSyncingPasses] = useState(false);

  useEffect(() => {
    if (section === "passes") {
      syncIssuedPasses().catch(() => {});
    }
  }, [section]);

  // Trakt states
  const [traktClientIdInput, setTraktClientIdInput] = useState(traktSettings?.clientId || "");
  const [traktTokenInput, setTraktTokenInput] = useState(traktSettings?.accessToken || "");
  const [savedTrakt, setSavedTrakt] = useState(false);
  const [refreshingTrakt, setRefreshingTrakt] = useState(false);


  // Telegram Drive WebDAV modal states
  const [showTelegramModal, setShowTelegramModal] = useState(false);
  const [telegramRemoteName, setTelegramRemoteName] = useState("telegram-drive");
  const [telegramUrl, setTelegramUrl] = useState("http://127.0.0.1:8551/dav/fd881c0f554f776020c2b1edeae05899af73142dc3d768ab029638b9f01ca33d/");
  const [telegramUser, setTelegramUser] = useState("");
  const [telegramPass, setTelegramPass] = useState("");
  const [isConnectingTelegram, setIsConnectingTelegram] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);

  // DLNA & Xbox Casting state
  const [dlnaStatus, setDlnaStatus] = useState<DlnaStatus | null>(null);
  const [dlnaRemote, setDlnaRemote] = useState<string>("telegram-drive");
  const [dlnaPath, setDlnaPath] = useState<string>("");
  const [dlnaPort, setDlnaPort] = useState<number>(8200);
  const [dlnaFriendlyName, setDlnaFriendlyName] = useState<string>("RcloneFlix (Xbox & TV)");
  const [isOperatingDlna, setIsOperatingDlna] = useState<boolean>(false);

  // Tailscale state
  const [tailscaleStatus, setTailscaleStatus] = useState<TailscaleStatusResult | null>(null);
  const [tailscaleRoutes, setTailscaleRoutes] = useState<TailscaleRoute[]>([]);
  const [loadingTailscale, setLoadingTailscale] = useState<boolean>(false);
  const [operatingTailscale, setOperatingTailscale] = useState<boolean>(false);

  const fetchTailscaleStatus = async () => {
    setLoadingTailscale(true);
    try {
      const [statusRes, routesRes] = await Promise.all([
        getTailscaleStatus().catch(() => null),
        getTailscaleRoutes().catch(() => null),
      ]);
      setTailscaleStatus(statusRes);
      setTailscaleRoutes(routesRes?.routes || []);
    } catch {
      setTailscaleStatus(null);
      setTailscaleRoutes([]);
    } finally {
      setLoadingTailscale(false);
    }
  };

  const handleEnableServe = async () => {
    setOperatingTailscale(true);
    try {
      await setTailscaleServe(8443, 8551);
      useToastStore.getState().addToast("Tailscale Serve enabled (Private Tailnet)", "success");
      await fetchTailscaleStatus();
    } catch (e: any) {
      useToastStore.getState().addToast(`Failed enabling Tailscale Serve: ${e}`, "error");
    } finally {
      setOperatingTailscale(false);
    }
  };

  const handleEnableFunnel = async () => {
    setOperatingTailscale(true);
    try {
      await setTailscaleFunnel(8443, 8551);
      useToastStore.getState().addToast("Tailscale Funnel enabled (Public Internet)", "success");
      await fetchTailscaleStatus();
    } catch (e: any) {
      useToastStore.getState().addToast(`Failed enabling Tailscale Funnel: ${e}`, "error");
    } finally {
      setOperatingTailscale(false);
    }
  };

  const handleResetTailscale = async () => {
    setOperatingTailscale(true);
    try {
      await resetTailscaleRoutes();
      useToastStore.getState().addToast("Tailscale routes reset", "info");
      await fetchTailscaleStatus();
    } catch (e: any) {
      useToastStore.getState().addToast(`Failed resetting routes: ${e}`, "error");
    } finally {
      setOperatingTailscale(false);
    }
  };

  useEffect(() => {
    if (section === "dlna" || section === "libraries") {
      getDlnaStatus().then(setDlnaStatus).catch(() => {});
      fetchTailscaleStatus();
    }
  }, [section]);

  useEffect(() => {
    if (remotes.length > 0 && !remotes.some((r) => r.name === dlnaRemote)) {
      const td = remotes.find((r) => r.name === "telegram-drive" || r.name === "telegram");
      setDlnaRemote(td ? td.name : remotes[0].name);
    }
  }, [remotes]);

  const handleToggleDlna = async () => {
    setIsOperatingDlna(true);
    try {
      if (dlnaStatus?.running) {
        const res = await stopDlnaServer();
        setDlnaStatus(res);
        useToastStore.getState().addToast("DLNA Media Server stopped", "success");
      } else {
        const res = await startDlnaServer(
          rcloneConfigPath,
          dlnaRemote,
          dlnaPath,
          dlnaPort,
          dlnaFriendlyName
        );
        setDlnaStatus(res);
        useToastStore.getState().addToast(`DLNA Server active on port ${res.port}! Ready for Xbox & Smart TVs.`, "success");
      }
    } catch (err: any) {
      useToastStore.getState().addToast(err?.message || String(err) || "Failed to operate DLNA server", "error");
    } finally {
      setIsOperatingDlna(false);
    }
  };

  const handleConnectTelegram = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = telegramRemoteName.trim() || "telegram";
    const url = telegramUrl.trim();
    if (!url) {
      setTelegramError("WebDAV URL is required (e.g. http://127.0.0.1:8080/webdav)");
      return;
    }
    setIsConnectingTelegram(true);
    setTelegramError(null);
    try {
      const updated = await rcloneCreateWebdavRemote(
        rcloneConfigPath,
        name,
        url,
        telegramUser.trim() || undefined,
        telegramPass.trim() || undefined
      );
      useAppStore.getState().setRemotes(updated.map((r) => ({ name: r.name, type: r.remote_type })));
      useToastStore.getState().addToast(`Connected Telegram Drive remote "${name}"!`, "success");
      setShowTelegramModal(false);
    } catch (err: any) {
      setTelegramError(err.message || String(err) || "Failed to configure Telegram Drive WebDAV remote");
    } finally {
      setIsConnectingTelegram(false);
    }
  };

  const handleSaveKaggle = () => {
    setKaggleUsername(kaggleUserInput.trim());
    setKaggleKey(kaggleKeyInput.trim());
    setSavedKaggle(true);
    useToastStore.getState().addToast("Saved Kaggle credentials to secure store", "success");
    setTimeout(() => setSavedKaggle(false), 2000);
  };

  const handleTestKaggle = async () => {
    setTestingKaggle(true);
    setKaggleTestResult(null);
    try {
      const res = await testKaggleConnection(kaggleUserInput.trim(), kaggleKeyInput.trim());
      setKaggleTestResult(res);
      if (res.ok) {
        useToastStore.getState().addToast(res.message, "success");
      } else {
        useToastStore.getState().addToast(res.message, "error");
      }
    } catch (e: any) {
      const msg = e.message || String(e);
      setKaggleTestResult({ ok: false, message: msg });
      useToastStore.getState().addToast(msg, "error");
    } finally {
      setTestingKaggle(false);
    }
  };

  const handleImportKaggleJson = async () => {
    try {
      const creds = await importKaggleJson();
      if (creds.username && creds.key) {
        setKaggleUserInput(creds.username);
        setKaggleKeyInput(creds.key);
        setKaggleUsername(creds.username);
        setKaggleKey(creds.key);
        useToastStore.getState().addToast(`Imported credentials for @${creds.username} from ~/kaggle.json`, "success");
      }
    } catch (e: any) {
      useToastStore.getState().addToast(e.message || String(e), "error");
    }
  };

  useEffect(() => {
    if (section === "transcoder" && (!kaggleUserInput || !kaggleKeyInput)) {
      loadKaggleCredentials().then((creds) => {
        if (creds.username && creds.key) {
          setKaggleUserInput(creds.username);
          setKaggleKeyInput(creds.key);
          setKaggleUsername(creds.username);
          setKaggleKey(creds.key);
        }
      }).catch(() => {});
    }
  }, [section]);

  const handleSaveTraktCredentials = async () => {
    const cid = traktClientIdInput.trim();
    setTraktSettings({
      enabled: true,
      clientId: cid,
      accessToken: traktTokenInput.trim(),
      discoveryShelvesEnabled: true,
    });
    setSavedTrakt(true);
    useToastStore.getState().addToast("Credentials saved! Updating discovery shelves...", "success");
    setTimeout(() => setSavedTrakt(false), 2000);
    if (cid) {
      setRefreshingTrakt(true);
      let ok = await refreshSimklDiscovery(true);
      if (!ok) {
        ok = await refreshTraktDiscovery(true);
      }
      setRefreshingTrakt(false);
      if (ok) {
        useToastStore.getState().addToast("Discovery shelves updated!", "success");
      }
    }
  };

  const handleRefreshTraktDiscoveryNow = async () => {
    setRefreshingTrakt(true);
    let ok = await refreshSimklDiscovery(true);
    if (!ok) {
      ok = await refreshTraktDiscovery(true);
    }
    setRefreshingTrakt(false);
    if (ok) {
      useToastStore.getState().addToast("Discovery shelves updated!", "success");
    } else {
      useToastStore.getState().addToast("Failed to refresh discovery shelves. Check your API Client ID.", "error");
    }
  };

  const handleBrowseRcloneConfig = async () => {
    try {
      const selected = await pickRcloneConfig();
      if (selected) {
        setRcloneConfigPath(selected);
        const parsed = await parseRcloneConfig(selected);
        setRemotes(parsed.map((r) => ({ name: r.name, type: r.remote_type })));
        try {
          const content = await readTextFile(selected);
          setRcloneConfigContent(content);
        } catch {}
        useToastStore.getState().addToast(`Loaded ${parsed.length} remotes from ${selected}`, "success");
      }
    } catch (e: any) {
      useToastStore.getState().addToast(`Failed loading config: ${e?.message || e}`, "error");
    }
  };

  const handleReloadRemotes = async () => {
    try {
      const targetPath = rcloneConfigPath || "";
      const parsed = await parseRcloneConfig(targetPath);
      setRemotes(parsed.map((r) => ({ name: r.name, type: r.remote_type })));
      useToastStore.getState().addToast(`Refreshed ${parsed.length} remotes`, "success");
    } catch (e: any) {
      useToastStore.getState().addToast(`Failed reloading remotes: ${e?.message || e}`, "error");
    }
  };

  // New/editing library state
  const [newLib, setNewLib] = useState<{ name: string; type: LibraryType; remotePaths: string[] } | null>(null);
  const [editingLib, setEditingLib] = useState<Library | null>(null);

  // Remote browser modal state
  const [showBrowserFor, setShowBrowserFor] = useState<{ mode: "new" | "edit"; pathIndex: number } | null>(null);

  // Adult PIN form state
  const [pinInput, setPinInput] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");

  // Diagnostics
  const [logPath, setLogPath] = useState("");
  const [logTail, setLogTail] = useState("");

  const refreshLog = async () => {
    try {
      setLogTail(await readLogTail(500));
    } catch (e) {
      setLogTail(`Could not read log: ${e}`);
    }
  };

  useEffect(() => {
    if (section !== "diagnostics") return;
    getLogPath().then(setLogPath).catch(() => {});
    void refreshLog();
  }, [section]);

  // Sync state
  const [syncMsg, setSyncMsg] = useState("");
  const [backupFolder, setBackupFolder] = useState(
    () => localStorage.getItem("rcloneflix-backup-folder") ?? ""
  );
  const [showBackupBrowser, setShowBackupBrowser] = useState<"folder" | "file" | null>(null);
  const [artStats, setArtStats] = useState<{ files: number; bytes: number } | null>(null);
  const [photoStats, setPhotoStats] = useState<{ files: number; bytes: number } | null>(null);

  useEffect(() => {
    if (section === "sync") {
      artworkCacheStats().then(setArtStats).catch(() => {});
      vaultPhotoCacheStats().then(setPhotoStats).catch(() => {});
    }
  }, [section]);

  useEffect(() => {
    if (backupFolder) localStorage.setItem("rcloneflix-backup-folder", backupFolder);
  }, [backupFolder]);

  const handleRemoteBackup = async () => {
    setSyncMsg("Backing up…");
    try {
      const bytes = await backupToRemote(backupFolder.trim());
      setSyncMsg(`✓ Backed up (${(bytes / 1024).toFixed(0)} KB)`);
      useToastStore.getState().addToast("Backup written to remote", "success");
    } catch (e) {
      setSyncMsg("");
      useToastStore.getState().addToast(`Backup failed: ${e}`, "error", 8000);
    }
    setTimeout(() => setSyncMsg(""), 5000);
  };

  const handleRemoteRestore = async (remotePath: string) => {
    setSyncMsg("Restoring…");
    try {
      const r = await restoreFromRemote(remotePath);
      setSyncMsg("");
      useToastStore
        .getState()
        .addToast(
          `Restored from ${r.deviceName}: +${r.itemsAdded} items, ${r.progressUpdated} progress updates`,
          "success",
          8000
        );
    } catch (e) {
      setSyncMsg("");
      useToastStore.getState().addToast(`Restore failed: ${e}`, "error", 8000);
    }
  };

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  useEffect(() => {
    setTmdbInput(tmdbApiKey);
    setPornDbInput(thePornDbApiKey);
    setKaggleUserInput(kaggleUsername);
    setKaggleKeyInput(kaggleKey);
  }, [tmdbApiKey, thePornDbApiKey, kaggleUsername, kaggleKey]);


  const handleSaveApiKeys = () => {
    setTmdbApiKey(tmdbInput.trim());
    setThePornDbApiKey(pornDbInput.trim());
    setSavedApiKeys(true);
    useToastStore.getState().addToast("Settings & API keys saved successfully!", "success");
    setTimeout(() => setSavedApiKeys(false), 2500);
  };

  const handleAddLibrary = () => {
    if (!newLib) return;
    const cleanPaths = newLib.remotePaths.map((p) => p.trim()).filter(Boolean);
    if (!newLib.name.trim() || cleanPaths.length === 0) {
      useToastStore.getState().addToast("Please provide a name and at least one folder path (remote or local)", "error");
      return;
    }

    addLibrary({
      id: `lib-${Date.now()}`,
      name: newLib.name.trim(),
      type: newLib.type,
      remotePaths: cleanPaths,
    });

    if (newLib.type === "photos") {
      const firstPath = cleanPaths[0] || "";
      const isLocal = isLocalPath(firstPath);
      const remote = isLocal ? "LOCAL" : firstPath.split(":")[0] || "Photos";
      const folder = isLocal ? firstPath : firstPath.split(":")[1] || "Photos";
      const { photoSettings, setPhotoSettings } = useAppStore.getState();
      if (!photoSettings.configured) {
        setPhotoSettings({
          configured: true,
          remoteName: remote,
          folder,
          isEncrypted: remote.toLowerCase().includes("crypt"),
        });
      }
    }

    setNewLib(null);
    useToastStore.getState().addToast("Library added successfully!", "success");
  };

  const handleSaveLibEdit = () => {
    if (!editingLib) return;
    const cleanPaths = editingLib.remotePaths.map((p) => p.trim()).filter(Boolean);
    if (cleanPaths.length === 0) {
      useToastStore.getState().addToast("Please provide at least one valid folder path (remote or local)", "error");
      return;
    }

    updateLibrary(editingLib.id, {
      name: editingLib.name.trim() || editingLib.type,
      type: editingLib.type,
      remotePaths: cleanPaths,
    });
    setEditingLib(null);
    useToastStore.getState().addToast("Library updated successfully!", "success");
  };

  const handleSetPin = async () => {
    const pin = pinInput.trim();
    const confirmPin = pinConfirm.trim();

    if (!/^\d+$/.test(pin) || ![4, 5, 6].includes(pin.length)) {
      useToastStore.getState().addToast("PIN must be 4, 5 or 6 digits", "error");
      return;
    }
    if (pin !== confirmPin) {
      useToastStore.getState().addToast("PINs do not match", "error");
      return;
    }

    setAdultPin(await hashPin(pin), pin.length as 4 | 5 | 6);
    setPinInput("");
    setPinConfirm("");
    useToastStore.getState().addToast("Adult PIN set — the library is now locked", "success");
  };

  const handleClearPin = () => {
    clearAdultPin();
    setPinInput("");
    setPinConfirm("");
    useToastStore.getState().addToast("Adult PIN removed", "info");
  };

  const browserTargetPath = showBrowserFor
    ? showBrowserFor.mode === "new"
      ? newLib?.remotePaths[showBrowserFor.pathIndex] ?? ""
      : editingLib?.remotePaths[showBrowserFor.pathIndex] ?? ""
    : "";

  const colonIdx = browserTargetPath.indexOf(":");
  const activeRemoteName = colonIdx >= 0 ? browserTargetPath.slice(0, colonIdx) : (remotes[0]?.name ?? "");
  const activeRemoteObj = remotes.find((r) => r.name === activeRemoteName) ?? remotes[0];

  return (
    <div className="flex h-full">
      {/* Settings Sub-nav */}
      <div className="w-56 bg-surface/50 border-r border-border p-4 flex flex-col gap-1">
        <h2 className="px-3 py-2 font-display text-lg text-bright tracking-wider">SETTINGS</h2>
        <nav className="space-y-1">
          <button
            onClick={() => setSection("libraries")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "libraries" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Folder size={16} /> Libraries
          </button>
          <button
            onClick={() => setSection("passes")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "passes" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Share2 size={16} /> Shared Passes
          </button>
          <button
            onClick={() => setSection("apikeys")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "apikeys" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Key size={16} /> API Keys & Client ID
          </button>
          <button
            onClick={() => setSection("playback")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "playback" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Play size={16} /> Playback
          </button>
          <button
            onClick={() => setSection("adult")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "adult" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Shield size={16} /> Adult & Privacy
          </button>
          <button
            onClick={() => setSection("diagnostics")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "diagnostics" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <AlertCircle size={16} /> Diagnostics
          </button>
          <button
            onClick={() => setSection("sync")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "sync" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Cloud size={16} /> Backup & Restore
          </button>
          <button
            onClick={() => setSection("trakt")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "trakt" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Compass size={16} /> Scrobbling & Discovery
          </button>
          <button
            onClick={() => setSection("transcoder")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "transcoder" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Zap size={16} /> Cloud Transcoder
          </button>
          <button
            onClick={() => setSection("dlna")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "dlna" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Cast size={16} /> Cast, DLNA &amp; Remote
          </button>
        </nav>

        <div className="mt-auto pt-4 border-t border-border">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-subtle">RcloneFlix v{version || "—"}</span>
          </div>
        </div>
      </div>

      {/* Main Settings Content */}
      <div className="flex-1 overflow-y-auto p-8">
        {section === "libraries" && (
          <div>
            <div className="flex items-center justify-between mb-6">
              <div>
                <h2 className="font-display text-3xl text-bright tracking-wide">LIBRARIES</h2>
                <p className="text-subtle font-body text-sm mt-1">Configure media folders mapped from your rclone remotes.</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setTelegramError(null);
                    setShowTelegramModal(true);
                  }}
                  className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5 hover:text-accent border border-accent/30"
                  title="Connect local Telegram-Drive desktop WebDAV endpoint"
                >
                  <HardDrive size={14} /> Add Telegram Drive (WebDAV)
                </button>
                {!newLib && (
                  <button
                    onClick={() => setNewLib({ name: "", type: "movies", remotePaths: [""] })}
                    className="btn-primary text-xs py-2 px-3 flex items-center gap-1.5"
                  >
                    <Plus size={14} /> Add Library
                  </button>
                )}
              </div>
            </div>

            {/* Add New Library Form */}
            {newLib && (
              <div className="bg-panel border border-accent/40 rounded-xl p-5 mb-6 space-y-4 shadow-xl">
                <h3 className="text-accent font-heading font-semibold text-sm">Add New Library</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-subtle text-xs mb-1 block">Library Name</label>
                    <input
                      type="text"
                      value={newLib.name}
                      onChange={(e) => setNewLib({ ...newLib, name: e.target.value })}
                      placeholder="e.g. 4K Movies"
                      className="input-field text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-subtle text-xs mb-1 block">Library Type</label>
                    <select
                      value={newLib.type}
                      onChange={(e) => setNewLib({ ...newLib, type: e.target.value as LibraryType })}
                      className="input-field text-sm"
                    >
                      {LIBRARY_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-subtle text-xs mb-1.5 block">Folder Paths (Remote e.g. gdrive:Movies or Local e.g. /home/user/Movies)</label>
                  <div className="space-y-2">
                    {newLib.remotePaths.map((path, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={path}
                          onChange={(e) => {
                            const updated = [...newLib.remotePaths];
                            updated[i] = e.target.value;
                            setNewLib({ ...newLib, remotePaths: updated });
                          }}
                          placeholder="gdrive:Path or /home/user/Media"
                          className="input-field text-sm font-mono flex-1"
                        />
                        <button
                          type="button"
                          onClick={() => setShowBrowserFor({ mode: "new", pathIndex: i })}
                          className="btn-secondary text-xs py-2 px-3 flex-shrink-0 flex items-center gap-1"
                          title="Browse remote storage"
                        >
                          <Cloud size={12} />
                          Remote…
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const picked = await pickLocalFolder();
                            if (picked) {
                              const updated = [...newLib.remotePaths];
                              updated[i] = picked;
                              setNewLib({ ...newLib, remotePaths: updated });
                            }
                          }}
                          className="btn-secondary text-xs py-2 px-3 flex-shrink-0 flex items-center gap-1"
                          title="Browse local computer folder"
                        >
                          <HardDrive size={12} />
                          Local…
                        </button>
                        {newLib.remotePaths.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setNewLib({
                                ...newLib,
                                remotePaths: newLib.remotePaths.filter((_, j) => j !== i),
                              })
                            }
                            className="p-2 text-subtle hover:text-danger"
                          >
                            <X size={16} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setNewLib({ ...newLib, remotePaths: [...newLib.remotePaths, ""] })}
                    className="mt-2 text-accent text-xs font-body hover:underline flex items-center gap-1"
                  >
                    <Plus size={12} /> Add Another Folder Path
                  </button>
                </div>

                <div className="flex gap-2 pt-2 border-t border-white/10">
                  <button onClick={handleAddLibrary} className="btn-primary text-xs py-2 px-4">
                    Save Library
                  </button>
                  <button onClick={() => setNewLib(null)} className="btn-secondary text-xs py-2 px-4">
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Configured Libraries List */}
            <div className="space-y-3">
              {libraries.map((lib) => (
                <div key={lib.id} className="bg-panel border border-border rounded-xl p-4">
                  {editingLib?.id === lib.id ? (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-subtle text-xs mb-1 block">Library Name</label>
                          <input
                            type="text"
                            value={editingLib.name}
                            onChange={(e) => setEditingLib({ ...editingLib, name: e.target.value })}
                            className="input-field text-sm"
                          />
                        </div>
                        <div>
                          <label className="text-subtle text-xs mb-1 block">Library Type</label>
                          <select
                            value={editingLib.type}
                            onChange={(e) => setEditingLib({ ...editingLib, type: e.target.value as LibraryType })}
                            className="input-field text-sm"
                          >
                            {LIBRARY_TYPES.map((t) => (
                              <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="text-subtle text-xs mb-1.5 block">Folder Paths (Remote e.g. gdrive:Movies or Local e.g. /home/user/Movies)</label>
                        <div className="space-y-2">
                          {editingLib.remotePaths.map((path, i) => (
                            <div key={i} className="flex items-center gap-2">
                              <input
                                type="text"
                                value={path}
                                onChange={(e) => {
                                  const updated = [...editingLib.remotePaths];
                                  updated[i] = e.target.value;
                                  setEditingLib({ ...editingLib, remotePaths: updated });
                                }}
                                placeholder="gdrive:Path or /home/user/Media"
                                className="input-field text-sm font-mono flex-1"
                              />
                              <button
                                type="button"
                                onClick={() => setShowBrowserFor({ mode: "edit", pathIndex: i })}
                                className="btn-secondary text-xs py-2 px-3 flex-shrink-0 flex items-center gap-1"
                                title="Browse remote storage"
                              >
                                <Cloud size={12} />
                                Remote…
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const picked = await pickLocalFolder();
                                  if (picked) {
                                    const updated = [...editingLib.remotePaths];
                                    updated[i] = picked;
                                    setEditingLib({ ...editingLib, remotePaths: updated });
                                  }
                                }}
                                className="btn-secondary text-xs py-2 px-3 flex-shrink-0 flex items-center gap-1"
                                title="Browse local computer folder"
                              >
                                <HardDrive size={12} />
                                Local…
                              </button>
                              {editingLib.remotePaths.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingLib({
                                      ...editingLib,
                                      remotePaths: editingLib.remotePaths.filter((_, j) => j !== i),
                                    })
                                  }
                                  className="p-2 text-subtle hover:text-danger"
                                >
                                  <X size={16} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditingLib({ ...editingLib, remotePaths: [...editingLib.remotePaths, ""] })}
                          className="mt-2 text-accent text-xs font-body hover:underline flex items-center gap-1"
                        >
                          <Plus size={12} /> Add Another Folder Path
                        </button>
                      </div>

                      <div className="flex gap-2 pt-2 border-t border-white/10">
                        <button onClick={handleSaveLibEdit} className="btn-primary text-xs py-2 px-4 flex items-center gap-1">
                          <Save size={14} /> Save Changes
                        </button>
                        <button onClick={() => setEditingLib(null)} className="btn-secondary text-xs py-2 px-4">
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-heading font-semibold text-white text-sm">{lib.name}</span>
                          <span className="text-xs font-mono bg-white/10 text-white/70 px-2 py-0.5 rounded capitalize">
                            {lib.type}
                          </span>
                        </div>
                        <div className="space-y-1">
                          {lib.remotePaths.map((p, idx) => (
                            <div key={idx} className="flex items-center gap-1.5 text-xs font-mono text-subtle truncate max-w-lg">
                              {isLocalPath(p) ? (
                                <span className="flex items-center gap-1 text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded text-[10px] font-semibold flex-shrink-0">
                                  <HardDrive size={10} /> Local
                                </span>
                              ) : (
                                <span className="flex items-center gap-1 text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded text-[10px] font-semibold flex-shrink-0">
                                  <Cloud size={10} /> Remote
                                </span>
                              )}
                              <span className="truncate">{p}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={async () => {
                            await scanLibrary(lib, { tmdb: tmdbApiKey, theporndb: thePornDbApiKey });
                          }}
                          disabled={syncState.syncing || scanState.status === "scanning"}
                          className="p-2 rounded hover:bg-white/10 text-white/70 hover:text-accent transition-colors disabled:opacity-40"
                          title={`Scan "${lib.name}" now`}
                        >
                          <RefreshCw
                            size={16}
                            className={scanState.status === "scanning" && scanState.currentLibrary === lib.name ? "animate-spin text-accent" : ""}
                          />
                        </button>
                        <button
                          onClick={() => setEditingLib({ ...lib, remotePaths: [...lib.remotePaths] })}
                          className="p-2 rounded hover:bg-white/10 text-white/70 hover:text-white transition-colors"
                        >
                          <Edit2 size={16} />
                        </button>
                        <button
                          onClick={() => removeLibrary(lib.id)}
                          className="p-2 rounded hover:bg-danger/20 text-danger transition-colors"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Storage Remotes in rclone.conf */}
            <div className="mt-8 pt-6 border-t border-border">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                  <h3 className="text-white font-heading font-semibold text-sm">Storage Remotes (rclone.conf)</h3>
                  <p className="text-subtle font-body text-xs mt-0.5">Remotes configured in your rclone config available for library mappings.</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleReloadRemotes}
                    className="btn-secondary text-xs py-1.5 px-2.5 flex items-center gap-1.5"
                    title="Reload remotes from active config file"
                  >
                    <RefreshCw size={12} /> Reload
                  </button>
                  <button
                    onClick={handleBrowseRcloneConfig}
                    className="btn-secondary text-xs py-1.5 px-2.5 flex items-center gap-1.5"
                    title="Select a different rclone.conf file"
                  >
                    <Folder size={12} /> Change Config
                  </button>
                  <button
                    onClick={() => {
                      setTelegramError(null);
                      setShowTelegramModal(true);
                    }}
                    className="btn-secondary text-xs py-1.5 px-2.5 flex items-center gap-1.5 text-accent"
                  >
                    <Plus size={12} /> Add WebDAV / Telegram
                  </button>
                </div>
              </div>

              {/* Active Config Path Banner */}
              <div className="flex items-center justify-between gap-3 px-3 py-2 bg-panel/60 border border-border/80 rounded-lg text-xs mb-3 font-mono">
                <span className="text-subtle shrink-0">Config File:</span>
                <span className="text-bright truncate flex-1 font-semibold" title={rcloneConfigPath || "Default auto-discovery"}>
                  {rcloneConfigPath || "Default (~/rclone (2).conf or ~/.config/rclone/rclone.conf)"}
                </span>
                <span className="text-[11px] text-accent bg-accent/10 px-2 py-0.5 rounded font-sans shrink-0">
                  {remotes.length} remote{remotes.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {remotes.map((r) => (
                  <div key={r.name} className="p-3 rounded-lg bg-panel border border-border flex items-center justify-between">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-1.5 rounded-md bg-accent/15 text-accent shrink-0">
                        <HardDrive size={14} />
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-white text-xs truncate">{r.name}:</p>
                        <p className="text-[10px] uppercase font-mono text-subtle truncate">{r.type}</p>
                      </div>
                    </div>
                    <span className="text-[10px] text-emerald-400 bg-emerald-950/40 border border-emerald-800/40 px-1.5 py-0.5 rounded font-mono">
                      Active
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* API Keys */}
        {section === "apikeys" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">API KEYS</h2>
              <p className="text-subtle font-body text-sm mt-1">Configure metadata providers and API credentials.</p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                  TMDB API Key (Optional Fallback)
                </label>
                <input
                  type="password"
                  value={tmdbInput}
                  onChange={(e) => setTmdbInput(e.target.value)}
                  placeholder="eyJhbGciOiJIUzI1NiJ9..."
                  className="input-field font-mono text-xs"
                />
                <p className="text-xs text-subtle mt-1">
                  Stremio Cinemeta provides free movie and TV metadata automatically. TMDB is only queried if Cinemeta has no match.
                </p>
              </div>

              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">ThePornDB API Token</label>
                <input
                  type="password"
                  value={pornDbInput}
                  onChange={(e) => setPornDbInput(e.target.value)}
                  placeholder="theporndb_api_token"
                  className="input-field font-mono text-xs"
                />
              </div>

              <button onClick={handleSaveApiKeys} className="btn-primary text-xs py-2 px-5 flex items-center gap-1.5">
                {savedApiKeys ? <Check size={16} /> : <Save size={16} />}
                {savedApiKeys ? "Saved!" : "Save Credentials"}
              </button>
            </div>
          </div>
        )}

        {/* Playback */}
        {section === "playback" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">PLAYBACK</h2>
              <p className="text-subtle font-body text-sm mt-1">
                Choose the video engine and which audio track to prefer.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                  Preferred audio language
                </label>
                <select
                  value={playback.preferredAudioLanguage}
                  onChange={(e) => setPlaybackSettings({ preferredAudioLanguage: e.target.value })}
                  className="input-field text-sm"
                >
                  <option value="eng">English</option>
                  <option value="jpn">Japanese</option>
                  <option value="spa">Spanish</option>
                  <option value="fra">French</option>
                  <option value="deu">German</option>
                  <option value="">No preference (use file default)</option>
                </select>
                <p className="text-xs text-subtle mt-1">
                  Dual-audio files automatically select this track instead of whichever the
                  file lists first.
                </p>
              </div>

              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                  Preferred subtitle language
                </label>
                <select
                  value={playback.preferredSubtitleLanguage}
                  onChange={(e) => setPlaybackSettings({ preferredSubtitleLanguage: e.target.value })}
                  className="input-field text-sm"
                >
                  <option value="">Off</option>
                  <option value="eng">English</option>
                  <option value="jpn">Japanese</option>
                  <option value="spa">Spanish</option>
                  <option value="fra">French</option>
                  <option value="deu">German</option>
                </select>
              </div>

              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                  Video engine
                </label>
                <select
                  value={playback.videoEngine}
                  onChange={(e) =>
                    setPlaybackSettings({ videoEngine: e.target.value as typeof playback.videoEngine })
                  }
                  className="input-field text-sm"
                >
                  <option value="auto">Automatic (recommended)</option>
                  <option value="vlc">Always use VLC</option>
                  <option value="html5">Always use the built-in player</option>
                </select>
                <p className="text-xs text-subtle mt-1">
                  The built-in player is smoother but cannot switch audio tracks. Automatic
                  uses it for single-audio files and hands anything with multiple audio tracks
                  to VLC, so the track menu is always available when it is needed.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Adult & Privacy */}
        {section === "adult" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">ADULT &amp; PRIVACY</h2>
              <p className="text-subtle font-body text-sm mt-1">
                Lock the Adult library behind a PIN and hide it from the sidebar.
              </p>
            </div>

            <div className="bg-panel border border-border rounded-xl p-4 flex items-center justify-between">
              <div className="pr-4">
                <p className="font-heading font-semibold text-white text-sm flex items-center gap-2">
                  {adultSettings.pinEnabled ? (
                    <>
                      <Lock size={14} className="text-teal" /> PIN protection is on
                    </>
                  ) : (
                    <>
                      <EyeOff size={14} className="text-subtle" /> No PIN set
                    </>
                  )}
                </p>
                <p className="text-subtle font-body text-xs mt-1">
                  {adultSettings.pinEnabled
                    ? `${adultSettings.pinLength}-digit PIN required to open the Adult library.`
                    : "The Adult library opens without a prompt."}
                </p>
              </div>
              {adultSettings.pinEnabled && (
                <button onClick={handleClearPin} className="btn-secondary text-xs py-1.5 px-3 text-danger border-danger/30 flex-shrink-0">
                  Remove PIN
                </button>
              )}
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                  {adultSettings.pinEnabled ? "New PIN" : "Set PIN"} (4–6 digits)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))}
                  placeholder="••••"
                  className="input-field font-mono text-sm tracking-widest"
                />
              </div>
              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">Confirm PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={pinConfirm}
                  onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ""))}
                  placeholder="••••"
                  className="input-field font-mono text-sm tracking-widest"
                />
              </div>
              <button onClick={handleSetPin} className="btn-primary text-xs py-2 px-5 flex items-center gap-1.5">
                <Lock size={14} />
                {adultSettings.pinEnabled ? "Change PIN" : "Enable PIN"}
              </button>
            </div>

            <div className="bg-panel border border-border rounded-xl p-4 flex items-center justify-between">
              <div className="pr-4">
                <p className="font-heading font-semibold text-white text-sm">Hide from sidebar</p>
                <p className="text-subtle font-body text-xs mt-1">
                  Removes the Adult entry from navigation and the home screen rows.
                </p>
              </div>
              <button
                onClick={() => setAdultHidden(!adultSettings.hidden)}
                role="switch"
                aria-checked={adultSettings.hidden}
                className={`w-12 h-6 rounded-full flex-shrink-0 transition-colors relative ${
                  adultSettings.hidden ? "bg-accent" : "bg-muted"
                }`}
              >
                <span
                  className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${
                    adultSettings.hidden ? "left-7" : "left-1"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-start gap-2 text-xs text-subtle font-body bg-white/5 border border-white/10 rounded-lg p-3">
              <AlertCircle size={14} className="flex-shrink-0 mt-0.5 text-accent" />
              <span>
                This is a casual deterrent, not real access control — the PIN hash is stored on
                this machine and anyone with filesystem access can clear it. Don't rely on it to
                protect sensitive material.
              </span>
            </div>
          </div>
        )}

        {/* Diagnostics */}
        {section === "diagnostics" && (
          <div className="max-w-3xl space-y-5">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">DIAGNOSTICS</h2>
              <p className="text-subtle font-body text-sm mt-1">
                Everything the app does is written here — attach this when reporting a problem.
              </p>
            </div>

            <div className="bg-panel border border-border rounded-xl p-4">
              <p className="text-subtle font-body text-[10px] uppercase tracking-wider mb-1">Log file</p>
              <p className="text-text font-mono text-xs break-all">{logPath || "…"}</p>
            </div>

            <div className="flex gap-2">
              <button onClick={refreshLog} className="btn-secondary text-xs py-2 px-4 flex items-center gap-1.5">
                <RefreshCw size={14} /> Refresh
              </button>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(logTail).then(
                    () => useToastStore.getState().addToast("Log copied to clipboard", "success"),
                    () => useToastStore.getState().addToast("Could not copy log", "error")
                  );
                }}
                className="btn-secondary text-xs py-2 px-4"
              >
                Copy log
              </button>
            </div>

            <pre className="bg-void border border-border rounded-xl p-4 text-[11px] font-mono text-subtle overflow-auto max-h-[26rem] whitespace-pre-wrap break-all">
              {logTail || "No log entries yet."}
            </pre>
          </div>
        )}

        {/* Sync */}
        {section === "sync" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">BACKUP & RESTORE</h2>
              <p className="text-subtle font-body text-sm mt-1">
                Back up your library and watch progress to any rclone remote, and pick it
                back up on another machine. No sign-in needed — it uses the same rclone
                config you already loaded.
              </p>
            </div>

            <div>
              <label className="text-sm font-heading font-medium text-white mb-1.5 block">
                Backup folder
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={backupFolder}
                  onChange={(e) => setBackupFolder(e.target.value)}
                  placeholder="gdrive:RcloneFlix"
                  className="input-field text-sm font-mono flex-1"
                />
                <button
                  onClick={() => setShowBackupBrowser("folder")}
                  className="btn-secondary text-xs py-2 px-3 flex-shrink-0"
                >
                  Browse
                </button>
              </div>
              <p className="text-xs text-subtle mt-1">
                A single <span className="font-mono">{BACKUP_FILE}</span> is written here and
                overwritten on each backup.
              </p>
            </div>

            {syncMsg && <p className="text-xs font-mono text-accent">{syncMsg}</p>}
            {syncState.error && (
              <p className="text-xs font-mono text-danger bg-danger/10 p-3 rounded-lg break-all">
                {syncState.error}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                onClick={handleRemoteBackup}
                disabled={syncState.syncing || !backupFolder.trim()}
                className="btn-primary text-xs py-2.5 px-4 flex items-center gap-2 disabled:opacity-50"
              >
                <Cloud size={16} />
                {syncState.syncing ? "Working…" : "Back up now"}
              </button>
              <button
                onClick={() => setShowBackupBrowser("file")}
                disabled={syncState.syncing}
                className="btn-secondary text-xs py-2.5 px-4 flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw size={16} /> Restore from a backup…
              </button>
            </div>

            {syncState.lastSyncAt && (
              <p className="text-xs text-subtle font-body">
                Last synced {new Date(syncState.lastSyncAt).toLocaleString()}
              </p>
            )}

            <div className="flex items-start gap-2 text-xs text-subtle font-body bg-white/5 border border-white/10 rounded-lg p-3">
              <AlertCircle size={14} className="flex-shrink-0 mt-0.5 text-accent" />
              <span>
                Restoring merges rather than replaces: media you don't have is added, and
                watch progress keeps whichever side was watched most recently — so two
                machines converge instead of the last one to sync overwriting the other.
              </span>
            </div>

            <div className="pt-4 border-t border-border space-y-4">
              <div>
                <p className="text-subtle font-body text-[10px] uppercase tracking-wider mb-1.5">
                  Local Storage Cache Cap
                </p>
                <div className="flex items-center justify-between">
                  <p className="text-text font-body text-xs">
                    Limit local disk usage for cached covers and photo previews.
                  </p>
                  <select
                    value={localStorageCapMb || 200}
                    onChange={(e) => setLocalStorageCapMb(Number(e.target.value))}
                    className="px-2.5 py-1.5 rounded-lg bg-panel border border-border text-bright text-xs font-mono focus:outline-none focus:border-accent"
                  >
                    <option value={100}>100 MB</option>
                    <option value={200}>200 MB (Default)</option>
                    <option value={500}>500 MB</option>
                    <option value={1000}>1,000 MB (1 GB)</option>
                    <option value={2000}>2,000 MB (2 GB)</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 border-t border-border/40">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-text font-body text-xs font-medium">
                      Remote Cover Art Mirroring
                    </p>
                    <p className="text-subtle font-body text-[11px] mt-0.5">
                      Mirror covers to {remotes[0]?.name ? `${remotes[0].name}:.artwork/` : "cloud remote"} to survive CDN 404s.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setArtworkRemoteMirrorEnabled(!artworkRemoteMirrorEnabled)}
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                      artworkRemoteMirrorEnabled ? "bg-accent" : "bg-panel border border-border"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-bright transition-transform ${
                        artworkRemoteMirrorEnabled ? "translate-x-4" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t border-border/40">
                <p className="text-subtle font-body text-[10px] uppercase tracking-wider mb-2">
                  Poster cache
                </p>
                <div className="flex items-center justify-between">
                  <p className="text-text font-body text-xs">
                    {artStats
                      ? `${artStats.files} images · ${(artStats.bytes / 1024 / 1024).toFixed(1)} MB`
                      : "…"}
                  </p>
                  <button
                    onClick={async () => {
                      await clearArtworkCache();
                      setArtStats(await artworkCacheStats());
                      useToastStore.getState().addToast("Poster cache cleared", "info");
                    }}
                    className="btn-secondary text-xs py-1 px-3"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t border-border/40">
                <p className="text-subtle font-body text-[10px] uppercase tracking-wider mb-2">
                  Photo disk cache
                </p>
                <div className="flex items-center justify-between">
                  <p className="text-text font-body text-xs">
                    {photoStats
                      ? `${photoStats.files} items · ${(photoStats.bytes / 1024 / 1024).toFixed(1)} MB`
                      : "…"}
                  </p>
                  <button
                    onClick={async () => {
                      await clearVaultPhotoCache();
                      setPhotoStats(await vaultPhotoCacheStats());
                      useToastStore.getState().addToast("Photo cache cleared", "info");
                    }}
                    className="btn-secondary text-xs py-1 px-3"
                  >
                    Clear
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {section === "passes" && (
          <div className="space-y-8 max-w-4xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-3xl text-bright tracking-wide">
                  ACCESS PASSES (.rflix)
                </h2>
                <p className="text-subtle font-body text-sm mt-1">
                  Serverless, encrypted library sharing with scoped credentials, single-use activation, and strict expiry.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowCreatePassModal(true)}
                  className="flex items-center gap-2 px-3.5 py-2 bg-accent text-void rounded-lg font-body text-xs font-semibold hover:bg-accent-hover transition-colors shadow-accent-glow"
                >
                  <Share2 size={15} />
                  <span>Create Access Pass</span>
                </button>
                <button
                  onClick={() => setShowImportPassModal(true)}
                  className="flex items-center gap-2 px-3.5 py-2 bg-panel border border-border text-bright rounded-lg font-body text-xs font-semibold hover:bg-panel/80 transition-colors"
                >
                  <Plus size={15} />
                  <span>Import Access Pass</span>
                </button>
              </div>
            </div>

            {/* Sub-section 1: Imported Passes */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <div>
                  <h3 className="font-display text-lg text-bright">
                    IMPORTED SHARED LIBRARIES
                  </h3>
                  <p className="font-body text-xs text-subtle">
                    Libraries shared with you by friends. Streaming is direct from their cloud.
                  </p>
                </div>
                <span className="font-mono text-xs text-subtle">
                  {libraries.filter((l) => l.isSharedPass).length} active
                </span>
              </div>

              {libraries.filter((l) => l.isSharedPass).length === 0 ? (
                <div className="p-8 text-center bg-panel/30 border border-border rounded-xl">
                  <Share2 size={32} className="mx-auto text-subtle/50 mb-2" />
                  <p className="font-body text-sm text-subtle">
                    No shared passes imported yet.
                  </p>
                  <button
                    onClick={() => setShowImportPassModal(true)}
                    className="mt-3 text-accent font-body text-xs font-semibold hover:underline"
                  >
                    Import a .rflix pass from a friend →
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {libraries
                    .filter((l) => l.isSharedPass)
                    .map((lib) => {
                      const isExpired =
                        lib.isExpired ||
                        (lib.expiresAt && Date.now() >= lib.expiresAt);

                      return (
                        <div
                          key={lib.id}
                          className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all ${
                            isExpired
                              ? "bg-danger/5 border-danger/30"
                              : "bg-panel/50 border-border"
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-display text-base text-bright">
                                {lib.name}
                              </span>
                              <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-accent/10 border border-accent/20 text-accent uppercase font-semibold">
                                {lib.type}
                              </span>
                              {isExpired ? (
                                <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-danger/20 text-danger border border-danger/30 font-semibold">
                                  Expired
                                </span>
                              ) : (
                                <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-teal/20 text-teal border border-teal/30 font-semibold">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="font-body text-xs text-subtle flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span>
                                Host:{" "}
                                <strong className="text-text font-medium">
                                  {lib.grantorLabel || "Friend"}
                                </strong>
                              </span>
                              <span>·</span>
                              <span>
                                Expires:{" "}
                                <strong className="text-text font-medium">
                                  {lib.expiresAt
                                    ? new Date(lib.expiresAt).toLocaleDateString(
                                        undefined,
                                        {
                                          month: "short",
                                          day: "numeric",
                                          year: "numeric",
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        }
                                      )
                                    : "Lifetime"}
                                </strong>
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              onClick={async () => {
                                if (
                                  confirm(
                                    `Remove shared library "${lib.name}"? This will clean up scoped remotes and cached metadata.`
                                  )
                                ) {
                                  await removeSharedPass(lib.passId || lib.id);
                                  useToastStore
                                    .getState()
                                    .addToast("Shared library removed", "info");
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-danger/10 hover:bg-danger/20 border border-danger/30 text-danger font-body text-xs font-semibold transition-colors"
                            >
                              Remove (1-Click)
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Sub-section 2: Issued Passes */}
            <div className="space-y-4 pt-4">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <div>
                  <h3 className="font-display text-lg text-bright">
                    ISSUED ACCESS PASSES
                  </h3>
                  <p className="font-body text-xs text-subtle">
                    Passes you created for friends. You can revoke access at any time.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-subtle">
                    {issuedPasses?.length || 0} passes
                  </span>
                  <button
                    onClick={async () => {
                      setSyncingPasses(true);
                      await syncIssuedPasses();
                      setSyncingPasses(false);
                      useToastStore.getState().addToast("Pass statuses synchronized from cloud", "info");
                    }}
                    disabled={syncingPasses}
                    className="p-1.5 rounded-lg bg-surface/50 border border-border text-subtle hover:text-white hover:border-accent/40 transition-colors flex items-center gap-1.5 text-xs"
                    title="Sync pass claim & expiry statuses from cloud"
                  >
                    <RefreshCw size={12} className={syncingPasses ? "animate-spin text-accent" : ""} />
                    <span>Sync</span>
                  </button>
                </div>
              </div>

              {(!issuedPasses || issuedPasses.length === 0) ? (
                <div className="p-8 text-center bg-panel/30 border border-border rounded-xl">
                  <Share2 size={32} className="mx-auto text-subtle/50 mb-2" />
                  <p className="font-body text-sm text-subtle">
                    You haven't generated any access passes yet.
                  </p>
                  <button
                    onClick={() => setShowCreatePassModal(true)}
                    className="mt-3 text-accent font-body text-xs font-semibold hover:underline"
                  >
                    Create your first access pass →
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {issuedPasses.map((pass) => {
                    const isRevoked = pass.status === "revoked";

                    return (
                      <div
                        key={pass.passId}
                        className="p-4 rounded-xl bg-panel/50 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-display text-base text-bright">
                              {pass.label}
                            </span>
                            <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-accent/10 border border-accent/20 text-accent font-medium">
                              {formatDuration(pass.duration)}
                            </span>
                            {isRevoked ? (
                              <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-danger/20 text-danger border border-danger/30 font-semibold">
                                Revoked
                              </span>
                            ) : pass.status === "expired" ? (
                              <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30 font-semibold">
                                Expired
                              </span>
                            ) : pass.status === "claimed" ? (
                              <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 font-semibold">
                                Claimed & Active
                              </span>
                            ) : (
                              <span className="font-body text-[11px] px-2 py-0.5 rounded-full bg-teal/20 text-teal border border-teal/30 font-medium capitalize">
                                Unclaimed
                              </span>
                            )}
                          </div>
                          <div className="font-body text-xs text-subtle flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>
                              Created:{" "}
                              {new Date(pass.createdAt).toLocaleDateString()}
                            </span>
                            <span>·</span>
                            <span>
                              Libraries:{" "}
                              {pass.sharedLibraries.map((l) => l.name).join(", ")}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {!isRevoked && (
                            <button
                              onClick={async () => {
                                if (
                                  confirm(
                                    `Revoke access pass "${pass.label}"? Your friend's access will be severed immediately.`
                                  )
                                ) {
                                  await revokeIssuedPass(pass.passId);
                                  useToastStore
                                    .getState()
                                    .addToast("Pass revoked successfully", "info");
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-danger/10 hover:bg-danger/20 border border-danger/30 text-danger font-body text-xs font-semibold transition-colors"
                            >
                              Revoke Access
                            </button>
                          )}
                          <button
                            onClick={() => {
                              removeIssuedPass(pass.passId);
                              useToastStore
                                .getState()
                                .addToast("Pass record removed", "info");
                            }}
                            className="p-1.5 text-subtle hover:text-danger rounded-lg hover:bg-white/5 transition-colors"
                            title="Delete Pass Record"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {section === "trakt" && (
          <div className="max-w-2xl space-y-8">
            <div>
              <h3 className="font-display text-2xl text-bright mb-1">SCROBBLING & DISCOVERY</h3>
              <p className="text-subtle font-body text-sm">
                Optional playback scrobbling and curated discovery shelves powered by Simkl (100% Free) or Trakt.tv.
              </p>
            </div>

            {/* Privacy & Anti-Phone-Home Callout */}
            <div className="p-4 rounded-xl bg-panel border border-accent/30 flex items-start gap-3.5">
              <Shield className="text-accent shrink-0 mt-0.5" size={20} />
              <div className="text-xs font-body text-text space-y-1">
                <p className="font-semibold text-bright text-sm">Zero Forced Telemetry Guarantee</p>
                <p className="text-subtle leading-relaxed">
                  Unlike Plex, RcloneFlix does <span className="text-white font-medium">not</span> phone home, inject unwanted recommendation algorithms, or track your media.
                  All scrobbling features and discovery shelves are <span className="text-accent font-medium">100% opt-in</span> and disabled by default. If disabled, zero network requests are ever made.
                </p>
              </div>
            </div>

            {/* Master Toggle */}
            <div className="p-5 rounded-xl bg-panel border border-border flex items-center justify-between">
              <div>
                <p className="text-sm font-body font-semibold text-bright">Enable Scrobbler & Discovery</p>
                <p className="text-xs text-subtle font-body mt-0.5">
                  Allows scrobbling watch progress and enabling 48-hour discovery shelves.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTraktSettings({ enabled: !traktSettings?.enabled })}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  traktSettings?.enabled ? "bg-accent" : "bg-white/10"
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    traktSettings?.enabled ? "translate-x-5 bg-void" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            {traktSettings?.enabled && (
              <div className="space-y-6">
                {/* Credentials */}
                <div className="p-5 rounded-xl bg-panel border border-border space-y-4">
                  <h4 className="text-sm font-body font-semibold text-bright">API Credentials</h4>
                  <div>
                    <label className="block text-xs font-body text-subtle mb-1.5">
                      Client ID (Simkl or Trakt)
                    </label>
                    <input
                      type="text"
                      value={traktClientIdInput}
                      onChange={(e) => setTraktClientIdInput(e.target.value)}
                      placeholder="e.g. 5f8a2..."
                      className="input-field w-full text-sm font-mono"
                    />
                    <p className="text-[11px] text-subtle mt-1.5 leading-relaxed">
                      <span className="text-accent font-semibold">Simkl (Recommended — 100% Free, No VIP):</span> Register a free app at{" "}
                      <a
                        href="https://simkl.com/apps/"
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent hover:underline"
                      >
                        simkl.com/apps
                      </a>{" "}
                      to get your Client ID. Or for Trakt:{" "}
                      <a
                        href="https://trakt.tv/oauth/applications"
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent hover:underline"
                      >
                        trakt.tv/oauth/applications
                      </a>.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-body text-subtle mb-1.5">
                      Access Token (Required for Scrobbling)
                    </label>
                    <input
                      type="password"
                      value={traktTokenInput}
                      onChange={(e) => setTraktTokenInput(e.target.value)}
                      placeholder="Personal OAuth access token"
                      className="input-field w-full text-sm font-mono"
                    />
                  </div>

                  <div className="pt-2 flex justify-end">
                    <button
                      onClick={handleSaveTraktCredentials}
                      className="btn-accent text-xs py-2 px-4 flex items-center gap-1.5"
                    >
                      {savedTrakt ? <Check size={14} /> : <Save size={14} />}
                      {savedTrakt ? "Saved" : "Save Credentials"}
                    </button>
                  </div>
                </div>

                {/* Sub-features: Scrobbler & Discovery */}
                <div className="p-5 rounded-xl bg-panel border border-border space-y-5">
                  <h4 className="text-sm font-body font-semibold text-bright">Features</h4>

                  {/* Scrobbler Toggle */}
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-body font-medium text-text">Playback Scrobbler</p>
                      <p className="text-xs text-subtle font-body mt-0.5">
                        Automatically report movie and TV episode watch states to your Trakt account.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setTraktSettings({ scrobbleEnabled: !traktSettings?.scrobbleEnabled })
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        traktSettings?.scrobbleEnabled ? "bg-accent" : "bg-white/10"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          traktSettings?.scrobbleEnabled ? "translate-x-5 bg-void" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {/* 48-Hour Discovery Shelves Toggle */}
                  <div className="flex items-center justify-between border-t border-border pt-4">
                    <div>
                      <p className="text-sm font-body font-medium text-text">
                        48-Hour Discovery Shelves on Home
                      </p>
                      <p className="text-xs text-subtle font-body mt-0.5">
                        Adds Trending & Anticipated movies and TV shows to your Home page. Strictly refreshed at most once every 48 hours to preserve rate limits.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const nextVal = !traktSettings?.discoveryShelvesEnabled;
                        setTraktSettings({
                          discoveryShelvesEnabled: nextVal,
                        });
                        if (nextVal && traktClientIdInput.trim()) {
                          setTimeout(() => {
                            handleRefreshTraktDiscoveryNow();
                          }, 50);
                        }
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        traktSettings?.discoveryShelvesEnabled ? "bg-accent" : "bg-white/10"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          traktSettings?.discoveryShelvesEnabled
                            ? "translate-x-5 bg-void"
                            : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Manual Refresh Discovery Button */}
                  {traktSettings?.discoveryShelvesEnabled && (
                    <div className="pt-2 flex items-center justify-between border-t border-border">
                      <span className="text-xs text-subtle font-body">
                        Last refreshed:{" "}
                        {traktSettings.lastDiscoveryFetchAt
                          ? new Date(traktSettings.lastDiscoveryFetchAt).toLocaleString()
                          : "Never"}
                      </span>
                      <button
                        onClick={handleRefreshTraktDiscoveryNow}
                        disabled={refreshingTrakt || !traktClientIdInput.trim()}
                        className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw size={13} className={refreshingTrakt ? "animate-spin text-accent" : ""} />
                        {refreshingTrakt ? "Refreshing…" : "Refresh Discovery Now"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Cloud Transcoder (Kaggle) */}
        {section === "transcoder" && (
          <div className="max-w-2xl space-y-6">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center text-accent">
                  <Zap size={18} />
                </div>
                <h2 className="font-display text-3xl text-bright tracking-wide">CLOUD TRANSCODER</h2>
              </div>
              <p className="text-subtle font-body text-sm mt-1">
                Offload CPU-intensive SVT-AV1 video encoding to free 4-vCPU Kaggle cloud instances (12 hours runtime, 30 GB RAM).
                Archive directly to <code className="text-accent font-mono text-xs">odrivecrypt</code> without taxing your local machine.
              </p>
            </div>

            {/* Guided 3-Step Setup */}
            <div className="bg-panel border border-border rounded-xl p-5 space-y-5">
              <h3 className="font-heading font-semibold text-white text-sm flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-accent/20 border border-accent/40 text-accent flex items-center justify-center text-xs">
                  1
                </span>
                Kaggle Account Setup &amp; Prerequisite Checklist
              </h3>

              <div className="space-y-3 text-xs text-subtle font-body">
                <div className="p-3 rounded-lg bg-surface/50 border border-border/80 flex items-center justify-between">
                  <div>
                    <strong className="text-white block">Step 1: Free Kaggle Account</strong>
                    <span>Sign up at Kaggle if you haven't already.</span>
                  </div>
                  <a
                    href="https://www.kaggle.com"
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1 shrink-0"
                  >
                    <span>kaggle.com</span>
                    <ExternalLink size={11} />
                  </a>
                </div>

                <div className="p-3 rounded-lg bg-surface/50 border border-border/80 flex items-center justify-between">
                  <div>
                    <strong className="text-white block">Step 2: One-Time Phone Verification (Required)</strong>
                    <span>Kaggle requires 1-time SMS verification to grant internet access to download/upload videos.</span>
                  </div>
                  <a
                    href="https://www.kaggle.com/settings"
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1 shrink-0 text-accent border-accent/30"
                  >
                    <span>Verify Phone</span>
                    <ExternalLink size={11} />
                  </a>
                </div>

                <div className="p-3 rounded-lg bg-surface/50 border border-border/80 flex items-center justify-between">
                  <div>
                    <strong className="text-white block">Step 3: Generate API Token</strong>
                    <span>In Kaggle Settings, scroll to "API" and click "Create New Token" to download kaggle.json.</span>
                  </div>
                  <a
                    href="https://www.kaggle.com/settings"
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1 shrink-0"
                  >
                    <span>API Settings</span>
                    <ExternalLink size={11} />
                  </a>
                </div>
              </div>

              {/* Credentials Form */}
              <div className="pt-3 border-t border-border space-y-4">
                <div>
                  <label className="text-xs font-heading font-medium text-white mb-1.5 block">
                    Kaggle Username
                  </label>
                  <input
                    type="text"
                    value={kaggleUserInput}
                    onChange={(e) => setKaggleUserInput(e.target.value)}
                    placeholder="e.g. clarkkent872"
                    className="input-field text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-xs font-heading font-medium text-white mb-1.5 block">
                    Kaggle API Key
                  </label>
                  <input
                    type="password"
                    value={kaggleKeyInput}
                    onChange={(e) => setKaggleKeyInput(e.target.value)}
                    placeholder="Paste 32-character key from kaggle.json"
                    className="input-field text-xs font-mono"
                  />
                  <p className="text-[11px] text-subtle font-body mt-1">
                    🔒 Kept strictly in the OS-level local secure store; never saved to localStorage.
                  </p>
                </div>

                {/* Test Result Message */}
                {kaggleTestResult && (
                  <div
                    className={`p-3 rounded-xl border flex items-start gap-2.5 text-xs font-body ${
                      kaggleTestResult.ok
                        ? "bg-emerald-950/40 border-emerald-800/40 text-emerald-200"
                        : "bg-red-950/40 border-red-800/40 text-red-200"
                    }`}
                  >
                    {kaggleTestResult.ok ? (
                      <Check size={15} className="text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle size={15} className="text-red-400 shrink-0 mt-0.5" />
                    )}
                    <span>{kaggleTestResult.message}</span>
                  </div>
                )}

                <div className="flex items-center gap-3 pt-2">
                  <button
                    onClick={handleSaveKaggle}
                    className="btn-primary text-xs py-2 px-4 flex items-center gap-1.5"
                  >
                    {savedKaggle ? <Check size={14} className="text-emerald-300" /> : <Save size={14} />}
                    <span>{savedKaggle ? "Saved" : "Save Credentials"}</span>
                  </button>

                  <button
                    onClick={handleTestKaggle}
                    disabled={testingKaggle || !kaggleUserInput.trim() || !kaggleKeyInput.trim()}
                    className="btn-secondary text-xs py-2 px-4 flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {testingKaggle ? (
                      <Loader2 size={14} className="animate-spin text-accent" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    <span>{testingKaggle ? "Testing..." : "Test Connection"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleImportKaggleJson}
                    title="Read credentials directly from ~/kaggle.json or ~/.kaggle/kaggle.json"
                    className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5"
                  >
                    <Folder size={14} />
                    <span>Import ~/kaggle.json</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Cloud Transcode Activity List */}
            <div className="bg-panel border border-border rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-heading font-semibold text-white text-sm">
                    Recent Cloud Transcode Jobs
                  </h3>
                  <p className="text-subtle font-body text-xs mt-0.5">
                    Jobs execute in Google/Kaggle's cloud even if RcloneFlix is closed.
                  </p>
                </div>
              </div>

              <CloudJobsActivityList />
            </div>
          </div>
        )}

        {/* Cast, DLNA & Remote Streaming */}
        {section === "dlna" && (
          <div className="max-w-2xl space-y-6">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center text-accent">
                  <Cast size={18} />
                </div>
                <h2 className="font-display text-3xl text-bright tracking-wide">CAST, DLNA &amp; REMOTE</h2>
              </div>
              <p className="text-subtle font-body text-sm mt-1">
                Stream media seamlessly across your devices. Cast directly to Chromecast, Google TV &amp; smart speakers, broadcast DLNA to Xbox &amp; Smart TVs, or expose WebDAV via Tailscale Serve &amp; Funnel.
              </p>
            </div>

            {/* Google Cast Section */}
            <GoogleCastSettingsSection />

            {/* Server Controls Card */}
            <div className="bg-panel border border-border rounded-xl p-5 space-y-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={`w-3 h-3 rounded-full ${dlnaStatus?.running ? "bg-emerald-400 animate-pulse ring-4 ring-emerald-500/20" : "bg-white/20"}`} />
                  <div>
                    <h3 className="font-heading font-semibold text-white text-sm">
                      {dlnaStatus?.running ? "DLNA Server Active" : "DLNA Server Inactive"}
                    </h3>
                    <p className="text-xs text-subtle font-body mt-0.5">
                      {dlnaStatus?.running
                        ? `Broadcasting on 0.0.0.0:${dlnaStatus.port} (${dlnaStatus.friendly_name})`
                        : "Turn on to share media with Xbox, Kodi, and Smart TVs on your Wi-Fi."}
                    </p>
                  </div>
                </div>

                <button
                  onClick={handleToggleDlna}
                  disabled={isOperatingDlna}
                  className={`text-xs py-2 px-4 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                    dlnaStatus?.running
                      ? "btn-danger"
                      : "btn-accent"
                  }`}
                >
                  {isOperatingDlna && <Loader2 size={13} className="animate-spin" />}
                  <span>{dlnaStatus?.running ? "Stop Server" : "Start DLNA Server"}</span>
                </button>
              </div>

              {dlnaStatus?.error && (
                <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/40 text-red-300 text-xs flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{dlnaStatus.error}</span>
                </div>
              )}

              {/* Configuration Inputs */}
              <div className="grid grid-cols-2 gap-4 border-t border-border/80 pt-4">
                <div>
                  <label className="block text-xs font-medium text-white mb-1.5">Source Remote</label>
                  <select
                    value={dlnaRemote}
                    onChange={(e) => setDlnaRemote(e.target.value)}
                    disabled={dlnaStatus?.running}
                    className="input-field w-full text-xs font-mono"
                  >
                    {remotes.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name} ({r.type})
                      </option>
                    ))}
                    {remotes.length === 0 && <option value="telegram-drive">telegram-drive</option>}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-white mb-1.5">Subfolder (Optional)</label>
                  <input
                    type="text"
                    value={dlnaPath}
                    onChange={(e) => setDlnaPath(e.target.value)}
                    disabled={dlnaStatus?.running}
                    placeholder="e.g. Movies TD or leave empty for root"
                    className="input-field w-full text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-white mb-1.5">Friendly Server Name</label>
                  <input
                    type="text"
                    value={dlnaFriendlyName}
                    onChange={(e) => setDlnaFriendlyName(e.target.value)}
                    disabled={dlnaStatus?.running}
                    placeholder="RcloneFlix (Xbox & TV)"
                    className="input-field w-full text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-white mb-1.5">LAN Port</label>
                  <input
                    type="number"
                    value={dlnaPort}
                    onChange={(e) => setDlnaPort(parseInt(e.target.value) || 8200)}
                    disabled={dlnaStatus?.running}
                    className="input-field w-full text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            {/* Device Quick Connect Instructions */}
            <div className="bg-panel border border-border rounded-xl p-5 space-y-4">
              <h3 className="font-heading font-semibold text-white text-sm flex items-center gap-2">
                <Tv size={15} className="text-accent" />
                How to Play Media on Your Devices
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-subtle font-body">
                <div className="p-3.5 rounded-lg bg-surface/50 border border-border/70 space-y-1.5">
                  <div className="flex items-center gap-2 text-white font-medium">
                    <span className="text-accent font-mono text-sm">🎮</span>
                    <span>Xbox (One, Series X/S)</span>
                  </div>
                  <p className="leading-relaxed">
                    Open <strong className="text-white">Xbox Media Player</strong> or <strong className="text-white">Kodi</strong> on your console. Navigate to <em>Media Servers</em>. Choose <em>"{dlnaFriendlyName}"</em> to stream immediately!
                  </p>
                </div>

                <div className="p-3.5 rounded-lg bg-surface/50 border border-border/70 space-y-1.5">
                  <div className="flex items-center gap-2 text-white font-medium">
                    <span className="text-accent font-mono text-sm">📺</span>
                    <span>Smart TVs &amp; Media Boxes</span>
                  </div>
                  <p className="leading-relaxed">
                    Open <strong className="text-white">VLC</strong>, <strong className="text-white">Infuse</strong>, or your TV's built-in media browser. Select <em>Local Network</em> &rarr; <em>RcloneFlix</em>. Zero transcoding, direct 4K playback.
                  </p>
                </div>
              </div>
            </div>

            {/* Tailscale Remote WebDAV Assistant */}
            <div className="bg-panel border border-border rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Wifi size={16} className="text-accent" />
                  <h3 className="font-heading font-semibold text-white text-sm">
                    Tailscale Remote Access (Serve &amp; Funnel)
                  </h3>
                </div>
                <button
                  onClick={fetchTailscaleStatus}
                  disabled={loadingTailscale}
                  className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1"
                >
                  <RefreshCw size={11} className={loadingTailscale ? "animate-spin" : ""} />
                  <span>Refresh</span>
                </button>
              </div>

              <p className="text-xs text-subtle font-body">
                Expose your local Telegram-Drive WebDAV (port 8551) securely across your private Tailscale tailnet (Serve) or to the global internet (Funnel) with automatic valid HTTPS TLS certificates.
              </p>

              {tailscaleStatus?.installed ? (
                <div className="p-3.5 rounded-lg bg-surface/60 border border-border/80 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-subtle">Tailscale Status:</span>
                    <span className={`font-mono text-xs font-semibold px-2 py-0.5 rounded ${
                      tailscaleStatus.running ? "bg-emerald-950/50 text-emerald-400 border border-emerald-800/40" : "bg-amber-950/50 text-amber-400 border border-amber-800/40"
                    }`}>
                      {tailscaleStatus.backend_state}
                    </span>
                  </div>

                  {tailscaleStatus.dns_name && (
                    <div className="flex items-center justify-between">
                      <span className="text-subtle">Tailscale Node DNS:</span>
                      <span className="font-mono text-white text-xs">{tailscaleStatus.dns_name}</span>
                    </div>
                  )}

                  {/* Active Routes Info */}
                  {tailscaleRoutes.length > 0 && (
                    <div className="pt-2 border-t border-border/60 space-y-1.5">
                      <span className="text-subtle font-medium">Active Proxy Routes:</span>
                      {tailscaleRoutes.map((r, idx) => (
                        <div key={idx} className="flex items-center justify-between p-2 rounded bg-black/30 border border-border/50 text-[11px] font-mono">
                          <span className="text-emerald-400">{r.url}</span>
                          <span className="text-subtle">&rarr; {r.target} {r.is_funnel ? "(Public Funnel)" : "(Private Serve)"}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {tailscaleStatus.running && tailscaleStatus.dns_name ? (
                    <div className="pt-2 border-t border-border/60 space-y-3">
                      <div>
                        <p className="text-subtle mb-1.5">Capability Access Link (Tokenized Passwordless WebDAV):</p>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            readOnly
                            value={`https://${tailscaleStatus.dns_name}:8443/dav/fd881c0f554f776020c2b1edeae05899af73142dc3d768ab029638b9f01ca33d/`}
                            className="input-field text-xs font-mono flex-1 text-emerald-400"
                          />
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(`https://${tailscaleStatus.dns_name}:8443/dav/fd881c0f554f776020c2b1edeae05899af73142dc3d768ab029638b9f01ca33d/`);
                              useToastStore.getState().addToast("WebDAV Capability URL copied!", "success");
                            }}
                            className="btn-secondary text-xs py-2 px-3 flex items-center gap-1 shrink-0"
                          >
                            <Copy size={12} /> Copy
                          </button>
                        </div>
                      </div>

                      {/* 1-Click Action Controls */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <button
                          onClick={handleEnableServe}
                          disabled={operatingTailscale}
                          className="btn-secondary text-xs py-2 px-3 flex items-center justify-center gap-1.5 text-accent font-semibold"
                          title="Expose WebDAV securely to your private Tailscale network devices only"
                        >
                          {operatingTailscale ? <Loader2 size={12} className="animate-spin" /> : <Lock size={12} />}
                          <span>Enable Serve (Tailnet)</span>
                        </button>

                        <button
                          onClick={handleEnableFunnel}
                          disabled={operatingTailscale}
                          className="btn-secondary text-xs py-2 px-3 flex items-center justify-center gap-1.5 text-emerald-400 font-semibold"
                          title="Expose WebDAV publicly to any web application on the internet"
                        >
                          {operatingTailscale ? <Loader2 size={12} className="animate-spin" /> : <Globe size={12} />}
                          <span>Enable Funnel (Public)</span>
                        </button>

                        <button
                          onClick={handleResetTailscale}
                          disabled={operatingTailscale}
                          className="btn-secondary text-xs py-2 px-3 flex items-center justify-center gap-1.5 text-subtle hover:text-white"
                          title="Clear and stop all active Tailscale Serve and Funnel proxies"
                        >
                          <X size={12} />
                          <span>Reset Routes</span>
                        </button>
                      </div>

                      <div className="p-3 rounded-lg bg-black/40 border border-border/50 text-[11px] text-subtle space-y-1">
                        <p className="font-semibold text-white/90">How Passwordless Capability URLs Work:</p>
                        <p className="leading-relaxed">
                          Telegram-Drive embeds a cryptographic 64-character capability token into its WebDAV path. When published over Tailscale Serve or Funnel, anyone with this full URL has authorized access to read and stream files—no HTTP Basic Auth password prompt is required. Keep your capability URL private if public Funnel is active.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="pt-2 border-t border-border/60">
                      <p className="text-amber-300/90 text-xs">
                        Tailscale is installed but not running or logged out. Run <code className="font-mono bg-black/40 px-1 py-0.5 rounded text-white">tailscale up</code> to generate your remote URLs.
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-3.5 rounded-lg bg-surface/40 border border-border/60 text-xs text-subtle">
                  Tailscale CLI is not detected on this system. Install Tailscale to enable zero-configuration HTTPS tunnels for WebDAV.
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Backup folder / file picker */}
      {showBackupBrowser && activeRemoteObj && (
        <RemoteBrowser
          remoteName={
            backupFolder.includes(":")
              ? backupFolder.slice(0, backupFolder.indexOf(":"))
              : activeRemoteObj.name
          }
          remoteType={activeRemoteObj.type}
          rcloneConfigPath={rcloneConfigPath}
          initialPath={backupFolder}
          fileMode={showBackupBrowser === "file"}
          fileFilter={/\.json(\.gz)?$/i}
          availableRemotes={remotes}
          onRemoteChange={(newRemote) => {
            const found = remotes.find((r) => r.name === newRemote);
            if (found) setBackupFolder(`${found.name}:`);
          }}
          selectLabel="Use this folder"
          onSelect={(picked) => {
            const mode = showBackupBrowser;
            setShowBackupBrowser(null);
            if (mode === "file" && /\.json(\.gz)?$/i.test(picked)) {
              void handleRemoteRestore(picked);
            } else {
              setBackupFolder(picked);
            }
          }}
          onClose={() => setShowBackupBrowser(null)}
        />
      )}

      {/* Folder Picker Modal */}
      {showBrowserFor && activeRemoteObj && (
        <RemoteBrowser
          remoteName={activeRemoteObj.name}
          remoteType={activeRemoteObj.type}
          rcloneConfigPath={rcloneConfigPath}
          initialPath={browserTargetPath}
          availableRemotes={remotes}
          onRemoteChange={(newRemote) => {
            const found = remotes.find((r) => r.name === newRemote);
            if (found && showBrowserFor) {
              if (showBrowserFor.mode === "new" && newLib) {
                const updated = [...newLib.remotePaths];
                updated[showBrowserFor.pathIndex] = `${found.name}:`;
                setNewLib({ ...newLib, remotePaths: updated });
              } else if (showBrowserFor.mode === "edit" && editingLib) {
                const updated = [...editingLib.remotePaths];
                updated[showBrowserFor.pathIndex] = `${found.name}:`;
                setEditingLib({ ...editingLib, remotePaths: updated });
              }
            }
          }}
          onSelect={(selectedPath: string) => {
            if (showBrowserFor.mode === "new" && newLib) {
              const updated = [...newLib.remotePaths];
              updated[showBrowserFor.pathIndex] = selectedPath;
              setNewLib({ ...newLib, remotePaths: updated });
            } else if (showBrowserFor.mode === "edit" && editingLib) {
              const updated = [...editingLib.remotePaths];
              updated[showBrowserFor.pathIndex] = selectedPath;
              setEditingLib({ ...editingLib, remotePaths: updated });
            }
            setShowBrowserFor(null);
          }}
          onClose={() => setShowBrowserFor(null)}
        />
      )}

      <CreateAccessPassModal
        isOpen={showCreatePassModal}
        onClose={() => setShowCreatePassModal(false)}
      />

      <ImportAccessPassModal
        isOpen={showImportPassModal}
        onClose={() => setShowImportPassModal(false)}
      />

      {/* Telegram Drive WebDAV Modal */}
      {showTelegramModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-panel border border-accent/40 rounded-2xl w-full max-w-md p-6 shadow-2xl relative font-body">
            <button
              onClick={() => setShowTelegramModal(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-subtle hover:text-white hover:bg-surface/50 transition-colors"
            >
              <X size={18} />
            </button>
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2.5 rounded-xl bg-accent/15 text-accent border border-accent/30">
                <HardDrive size={20} />
              </div>
              <div>
                <h3 className="font-heading font-semibold text-lg text-white">Add Telegram Drive (WebDAV)</h3>
                <p className="text-xs text-subtle">Connect local Telegram Drive via WebDAV loopback</p>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-surface/40 border border-border/70 mb-4 text-xs text-subtle space-y-1">
              <p className="font-medium text-white/90">Requires Telegram-Drive Desktop</p>
              <p>
                Launch <span className="text-accent font-semibold">Telegram-Drive</span> and enable desktop WebDAV access. RcloneFlix mounts your Telegram files directly as a remote.
              </p>
            </div>

            {telegramError && (
              <div className="p-3 mb-4 rounded-lg bg-red-950/40 border border-red-800/40 text-red-300 text-xs flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{telegramError}</span>
              </div>
            )}

            <form onSubmit={handleConnectTelegram} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-white mb-1">Remote Name in Rclone</label>
                <input
                  type="text"
                  value={telegramRemoteName}
                  onChange={(e) => setTelegramRemoteName(e.target.value)}
                  placeholder="telegram"
                  className="input-field text-sm"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-white mb-1">WebDAV URL</label>
                <input
                  type="text"
                  value={telegramUrl}
                  onChange={(e) => setTelegramUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8080/webdav"
                  className="input-field text-sm font-mono text-xs"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-white mb-1">Username (Optional)</label>
                  <input
                    type="text"
                    value={telegramUser}
                    onChange={(e) => setTelegramUser(e.target.value)}
                    placeholder="user"
                    className="input-field text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-white mb-1">Password / Key (Optional)</label>
                  <input
                    type="password"
                    value={telegramPass}
                    onChange={(e) => setTelegramPass(e.target.value)}
                    placeholder="••••••••"
                    className="input-field text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowTelegramModal(false)}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isConnectingTelegram}
                  className="btn-primary text-xs py-2 px-4 flex items-center gap-1.5"
                >
                  {isConnectingTelegram && <Loader2 size={14} className="animate-spin" />}
                  <span>{isConnectingTelegram ? "Connecting…" : "Mount Remote"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function CloudJobsActivityList() {
  const jobsMap = useCloudTranscodeStore((s) => s.jobs);
  const clearCompleted = useCloudTranscodeStore((s) => s.clearCompletedJobs);
  const clearAll = useCloudTranscodeStore((s) => s.clearAllJobs);
  const removeJob = useCloudTranscodeStore((s) => s.removeJob);
  const jobs = useMemo(() => Object.values(jobsMap), [jobsMap]);

  if (jobs.length === 0) {
    return (
      <div className="p-4 rounded-lg bg-surface/30 border border-border text-center text-xs text-subtle">
        No active or recent cloud transcode jobs.
      </div>
    );
  }

  const sorted = [...jobs].sort((a, b) => b.startedAt - a.startedAt);

  return (
    <div className="space-y-2">
      <div className="divide-y divide-border/40 rounded-lg border border-border overflow-hidden bg-surface/20">
        {sorted.map((job) => (
          <div key={job.id} className="p-3 flex items-center justify-between text-xs gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-white truncate max-w-xs">{job.title}</span>
                <span
                  className={`text-[10px] uppercase font-mono px-1.5 py-0.5 rounded border ${
                    job.status === "complete"
                      ? "bg-emerald-950/40 text-emerald-400 border-emerald-800/40"
                      : job.status === "error"
                      ? "bg-red-950/40 text-red-400 border-red-800/40"
                      : "bg-accent/15 text-accent border-accent/30 animate-pulse"
                  }`}
                >
                  {job.status}
                </span>
              </div>
              <p className="text-[11px] font-mono text-subtle truncate mt-0.5">
                {job.destRemoteFolder}/{job.targetFilename}
              </p>
              {job.failureMessage && (
                <p className="text-[11px] text-danger/80 truncate mt-0.5">
                  {job.failureMessage}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {job.kernelUrl && (
                <a
                  href={job.kernelUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1"
                >
                  <span>Kaggle</span>
                  <ExternalLink size={11} />
                </a>
              )}
              <button
                onClick={() => removeJob(job.id)}
                className="p-1.5 text-subtle hover:text-danger rounded hover:bg-white/5 transition-colors"
                title="Remove job"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-3 pt-1">
        <button
          onClick={clearCompleted}
          className="text-xs text-subtle hover:text-white transition-colors"
        >
          Clear Finished
        </button>
        <button
          onClick={() => {
            if (confirm("Clear all cloud transcode jobs from history?")) {
              clearAll();
            }
          }}
          className="text-xs text-danger/80 hover:text-danger transition-colors"
        >
          Clear All
        </button>
      </div>
    </div>
  );
}

function GoogleCastSettingsSection() {
  const {
    devices,
    selectedDevice,
    status,
    isScanning,
    scanDevices,
    addManualDevice,
    connect,
    disconnect,
    stop,
  } = useCastStore();

  const [manualIp, setManualIp] = useState("");
  const [manualName, setManualName] = useState("");
  const [connectingIp, setConnectingIp] = useState<string | null>(null);

  useEffect(() => {
    scanDevices();
  }, []);

  const handleConnect = async (device: CastDevice) => {
    setConnectingIp(device.ip);
    try {
      await connect(device);
    } catch (e) {
      console.error(e);
    } finally {
      setConnectingIp(null);
    }
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualIp.trim()) return;
    setConnectingIp(manualIp.trim());
    try {
      await addManualDevice(manualIp.trim(), manualName.trim() || undefined);
      setManualIp("");
      setManualName("");
    } catch (e) {
      console.error(e);
    } finally {
      setConnectingIp(null);
    }
  };

  return (
    <div className="bg-panel border border-border rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Cast size={16} className="text-accent" />
          <h3 className="font-heading font-semibold text-white text-sm">
            Google Cast &amp; Chromecast Devices
          </h3>
        </div>
        <button
          onClick={scanDevices}
          disabled={isScanning}
          className="btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1"
        >
          <RefreshCw size={11} className={isScanning ? "animate-spin" : ""} />
          <span>{isScanning ? "Scanning…" : "Scan LAN"}</span>
        </button>
      </div>

      <p className="text-xs text-subtle font-body">
        Wirelessly cast movies, TV shows, music, and audiobooks to Chromecast, Google TV, Android TV, and Google Nest speakers on your local network.
      </p>

      {/* Connected device banner */}
      {status.connected && selectedDevice && (
        <div className="p-3.5 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
            <div>
              <p className="font-semibold text-white">Connected: {selectedDevice.name}</p>
              <p className="text-[10px] text-subtle font-mono">{selectedDevice.ip}:{selectedDevice.port} &bull; State: {status.player_state}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={stop}
              className="btn-secondary text-xs py-1 px-2.5"
            >
              Stop
            </button>
            <button
              onClick={disconnect}
              className="text-xs text-red-400 hover:text-red-300 font-medium px-2 py-1"
            >
              Disconnect
            </button>
          </div>
        </div>
      )}

      {/* Devices list */}
      <div className="space-y-2">
        {devices.length === 0 ? (
          <div className="p-4 rounded-lg bg-surface/30 border border-border text-center text-xs text-subtle">
            {isScanning ? "Scanning network for Chromecast devices…" : "No Google Cast devices found on local network."}
          </div>
        ) : (
          devices.map((d) => {
            const isConnected = selectedDevice?.ip === d.ip && status.connected;
            const isConnecting = connectingIp === d.ip;
            return (
              <div
                key={d.id}
                className="p-3 rounded-lg bg-surface/50 border border-border/80 flex items-center justify-between text-xs"
              >
                <div>
                  <p className="font-semibold text-white">{d.name}</p>
                  <p className="text-[10px] text-subtle font-mono">{d.model} &bull; {d.ip}:{d.port}</p>
                </div>
                {isConnected ? (
                  <span className="text-[11px] text-accent font-semibold px-2 py-0.5 rounded bg-accent/20">
                    Connected
                  </span>
                ) : (
                  <button
                    onClick={() => handleConnect(d)}
                    disabled={isConnecting}
                    className="btn-secondary text-xs py-1 px-2.5 flex items-center gap-1"
                  >
                    {isConnecting && <Loader2 size={11} className="animate-spin" />}
                    <span>{isConnecting ? "Connecting…" : "Connect"}</span>
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Manual IP connect */}
      <form onSubmit={handleManualAdd} className="pt-2 border-t border-border/60 flex items-center gap-2">
        <input
          type="text"
          value={manualName}
          onChange={(e) => setManualName(e.target.value)}
          placeholder="Name (optional)"
          className="input-field text-xs w-36"
        />
        <input
          type="text"
          value={manualIp}
          onChange={(e) => setManualIp(e.target.value)}
          placeholder="Device IP (e.g. 192.168.1.50)"
          className="input-field text-xs font-mono flex-1"
          required
        />
        <button
          type="submit"
          disabled={!manualIp.trim() || connectingIp === manualIp.trim()}
          className="btn-secondary text-xs py-2 px-3 shrink-0 flex items-center gap-1"
        >
          <Plus size={12} />
          <span>Add &amp; Connect</span>
        </button>
      </form>
    </div>
  );
}
