import { useState, useEffect } from "react";
import {
  Folder, Lock, RefreshCw, Key, Shield, AlertCircle, Play,
  Trash2, Plus, Edit2, X, Cloud, EyeOff, Save, Check, HardDrive,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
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
import { pickLocalFolder, vaultPhotoCacheStats, clearVaultPhotoCache } from "../lib/tauri";

type SettingsSection = "libraries" | "apikeys" | "playback" | "adult" | "sync" | "diagnostics";

const LIBRARY_TYPES: { value: LibraryType; label: string }[] = [
  { value: "movies", label: "Movies" },
  { value: "tv", label: "TV Shows" },
  { value: "music", label: "Music" },
  { value: "audiobooks", label: "Audiobooks" },
  { value: "books", label: "Books (EPUB/PDF)" },
  { value: "adult", label: "Adult Content" },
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
  } = useAppStore();

  const [section, setSection] = useState<SettingsSection>("libraries");
  const [version, setVersion] = useState("");

  // Form states
  const [tmdbInput, setTmdbInput] = useState(tmdbApiKey);
  const [pornDbInput, setPornDbInput] = useState(thePornDbApiKey);
  const [googleClientIdInput, setGoogleClientIdInput] = useState(googleClientId);
  const [savedApiKeys, setSavedApiKeys] = useState(false);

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
    setGoogleClientIdInput(googleClientId);
  }, [tmdbApiKey, thePornDbApiKey, googleClientId]);


  const handleSaveApiKeys = () => {
    setTmdbApiKey(tmdbInput.trim());
    setThePornDbApiKey(pornDbInput.trim());
    setGoogleClientId(googleClientIdInput.trim());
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
            <Cloud size={16} /> Google Sync
          </button>
        </nav>

        <div className="mt-auto pt-4 border-t border-border">
          <span className="font-mono text-xs text-subtle">RcloneFlix v{version || "—"}</span>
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
              {!newLib && (
                <button
                  onClick={() => setNewLib({ name: "", type: "movies", remotePaths: [""] })}
                  className="btn-primary text-xs py-2 px-3 flex items-center gap-1.5"
                >
                  <Plus size={14} /> Add Library
                </button>
              )}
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
          </div>
        )}

        {/* API Keys */}
        {section === "apikeys" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">API KEYS & CLIENT ID</h2>
              <p className="text-subtle font-body text-sm mt-1">Configure metadata providers and Google OAuth authentication.</p>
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

              <div>
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">Google OAuth Client ID (Optional Custom App)</label>
                <input
                  type="text"
                  value={googleClientIdInput}
                  onChange={(e) => setGoogleClientIdInput(e.target.value)}
                  placeholder="your-client-id.apps.googleusercontent.com"
                  className="input-field font-mono text-xs"
                />
                <p className="text-xs text-subtle mt-1">Leave blank to use the built-in RcloneFlix OAuth client ID.</p>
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
              <h2 className="font-display text-3xl text-bright tracking-wide">SYNC</h2>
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
                  Photo Vault disk cache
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
                      useToastStore.getState().addToast("Photo Vault cache cleared", "info");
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
          selectLabel={showBackupBrowser === "file" ? "Use this folder" : "Use this folder"}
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
    </div>
  );
}
