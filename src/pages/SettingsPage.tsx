import { useState, useEffect } from "react";
import {
  Folder, Lock, RefreshCw, Key, Shield, AlertCircle, CheckCircle2,
  Trash2, Plus, Edit2, X, Cloud, LogOut, Chrome, Eye, EyeOff, Save, Check,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import {
  useAppStore,
  type Library,
  type LibraryType,
  type RcloneRemote,
} from "../store/appStore";
import { useToastStore } from "../store/toastStore";
import {
  startGoogleSignIn,
  exchangeOAuthCode,
  backupToDrive,
  restoreFromDrive,
  listenOAuthCallback,
} from "../lib/sync";
import { RemoteBrowser } from "../components/common/RemoteBrowser";

type SettingsSection = "libraries" | "apikeys" | "sync";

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
    googleAccount,
    syncState,
    setTmdbApiKey,
    setThePornDbApiKey,
    setGoogleClientId,
    addLibrary,
    removeLibrary,
    updateLibrary,
    setGoogleAccount,
  } = useAppStore();

  const [section, setSection] = useState<SettingsSection>("libraries");
  const [version, setVersion] = useState("0.2.1");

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

  // Sync state
  const [syncMsg, setSyncMsg] = useState("");
  const [oauthState, setOauthState] = useState<"idle" | "waiting" | "exchanging" | "error">("idle");
  const [oauthError, setOauthError] = useState("");

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion("0.2.1"));
  }, []);

  useEffect(() => {
    setTmdbInput(tmdbApiKey);
    setPornDbInput(thePornDbApiKey);
    setGoogleClientIdInput(googleClientId);
  }, [tmdbApiKey, thePornDbApiKey, googleClientId]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listenOAuthCallback(async (code) => {
      setOauthState("exchanging");
      try {
        const account = await exchangeOAuthCode(code);
        setGoogleAccount(account);
        setOauthState("idle");
        useToastStore.getState().addToast("Signed in with Google successfully!", "success");
      } catch (e) {
        setOauthState("error");
        setOauthError(String(e));
        useToastStore.getState().addToast(`Google Sign In failed: ${e}`, "error");
      }
    }).then((fn) => { unlisten = fn; });

    return () => { if (unlisten) unlisten(); };
  }, []);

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
      useToastStore.getState().addToast("Please provide a name and at least one remote path", "error");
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
      useToastStore.getState().addToast("Please provide at least one valid remote path", "error");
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

  const handleBackup = async () => {
    setSyncMsg("Backing up to Google Drive...");
    try {
      await backupToDrive();
      setSyncMsg("✓ Backup complete");
      useToastStore.getState().addToast("Backup uploaded to Google Drive!", "success");
    } catch (e) {
      setSyncMsg(`Error: ${String(e)}`);
      useToastStore.getState().addToast(`Backup error: ${e}`, "error");
    }
    setTimeout(() => setSyncMsg(""), 4000);
  };

  const handleRestore = async () => {
    setSyncMsg("Restoring from Google Drive...");
    try {
      await restoreFromDrive();
      setSyncMsg("✓ Restore complete");
      useToastStore.getState().addToast("Config & Library restored from Google Drive!", "success");
    } catch (e) {
      setSyncMsg(`Error: ${String(e)}`);
      useToastStore.getState().addToast(`Restore error: ${e}`, "error");
    }
    setTimeout(() => setSyncMsg(""), 4000);
  };

  const handleGoogleSignIn = async () => {
    setOauthState("waiting");
    setOauthError("");
    try {
      await startGoogleSignIn();
    } catch (e) {
      setOauthState("error");
      setOauthError(String(e));
    }
  };

  const handleSignOut = () => {
    setGoogleAccount(null);
    useToastStore.getState().addToast("Signed out of Google", "info");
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
            onClick={() => setSection("sync")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-colors ${
              section === "sync" ? "bg-panel text-accent font-semibold" : "text-subtle hover:text-text"
            }`}
          >
            <Cloud size={16} /> Google Sync
          </button>
        </nav>

        <div className="mt-auto pt-4 border-t border-border">
          <span className="font-mono text-xs text-subtle">RcloneFlix v{version}</span>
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
                  <label className="text-subtle text-xs mb-1.5 block">Remote Paths (e.g. gdrive:Movies or myremote:Media/Books)</label>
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
                          placeholder="gdrive:Path/To/Folder"
                          className="input-field text-sm font-mono flex-1"
                        />
                        <button
                          type="button"
                          onClick={() => setShowBrowserFor({ mode: "new", pathIndex: i })}
                          className="btn-secondary text-xs py-2 px-3 flex-shrink-0"
                        >
                          Browse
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
                        <label className="text-subtle text-xs mb-1.5 block">Remote Paths</label>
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
                                placeholder="gdrive:Path/To/Folder"
                                className="input-field text-sm font-mono flex-1"
                              />
                              <button
                                type="button"
                                onClick={() => setShowBrowserFor({ mode: "edit", pathIndex: i })}
                                className="btn-secondary text-xs py-2 px-3 flex-shrink-0"
                              >
                                Browse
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
                          <Plus size={12} /> Add Path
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
                        <div className="space-y-0.5">
                          {lib.remotePaths.map((p, idx) => (
                            <p key={idx} className="text-xs font-mono text-subtle truncate max-w-lg">{p}</p>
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
                <label className="text-sm font-heading font-medium text-white mb-1.5 block">TMDB API Key (Bearer Token)</label>
                <input
                  type="password"
                  value={tmdbInput}
                  onChange={(e) => setTmdbInput(e.target.value)}
                  placeholder="eyJhbGciOiJIUzI1NiJ9..."
                  className="input-field font-mono text-xs"
                />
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

        {/* Google Sync */}
        {section === "sync" && (
          <div className="max-w-xl space-y-6">
            <div>
              <h2 className="font-display text-3xl text-bright tracking-wide">GOOGLE DRIVE SYNC</h2>
              <p className="text-subtle font-body text-sm mt-1">Backup library configs, API keys, and watch progress to Google Drive.</p>
            </div>

            {googleAccount ? (
              <div className="space-y-4">
                <div className="bg-panel border border-teal/30 rounded-xl p-4 flex items-center justify-between">
                  <div>
                    <p className="font-heading font-semibold text-white text-sm">{googleAccount.displayName}</p>
                    <p className="text-subtle font-mono text-xs">{googleAccount.email}</p>
                  </div>
                  <button onClick={handleSignOut} className="btn-secondary text-xs py-1.5 px-3 text-danger border-danger/30">
                    Sign Out
                  </button>
                </div>

                {syncMsg && <p className="text-xs font-mono text-accent">{syncMsg}</p>}

                <div className="flex gap-3">
                  <button onClick={handleBackup} disabled={syncState.syncing} className="btn-primary text-xs py-2.5 px-4 flex items-center gap-2">
                    <Cloud size={16} /> {syncState.syncing ? "Backing up..." : "Backup to Google Drive"}
                  </button>
                  <button onClick={handleRestore} disabled={syncState.syncing} className="btn-secondary text-xs py-2.5 px-4 flex items-center gap-2">
                    <RefreshCw size={16} /> Restore from Google Drive
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-subtle text-sm">Connect your Google account to sync your configuration across machines.</p>
                {oauthError && <p className="text-xs text-danger font-mono bg-danger/10 p-3 rounded-lg">{oauthError}</p>}
                <button
                  onClick={handleGoogleSignIn}
                  disabled={oauthState === "waiting" || oauthState === "exchanging"}
                  className="btn-primary text-xs py-2.5 px-5 flex items-center gap-2 disabled:opacity-50"
                >
                  <Chrome size={16} />
                  {oauthState === "waiting"
                    ? "Waiting for Browser Auth..."
                    : oauthState === "exchanging"
                    ? "Signing In..."
                    : "Sign in with Google"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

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
