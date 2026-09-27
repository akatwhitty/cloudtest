import { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Home, Film, Tv, Music, BookOpen, Headphones,
  Shield, Settings, RefreshCw, Cloud, CloudOff, Lock, ListMusic, Images,
  CloudDownload, Globe,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { useAppStore } from "../../store/appStore";
import { scanAllLibraries } from "../../lib/scanner";
import { AddStreamBookmarkModal } from "../library/AddStreamBookmarkModal";

const NAV_ITEMS = [
  { path: "/home",       label: "Home",           icon: Home,          type: null },
  { path: "/movies",     label: "Movies",         icon: Film,          type: "movies" },
  { path: "/tv",         label: "TV Shows",       icon: Tv,            type: "tv" },
  { path: "/music",      label: "Music",          icon: Music,         type: "music" },
  { path: "/audiobooks", label: "Audiobooks",     icon: Headphones,    type: "audiobooks" },
  { path: "/books",      label: "Books",          icon: BookOpen,      type: "books" },
  { path: "/photos",     label: "Photos",         icon: Images,        type: null },
  { path: "/explorer",   label: "Cloud Explorer", icon: CloudDownload, type: null },
  { path: "/adult",      label: "Adult",          icon: Shield,        type: "adult" },
  { path: "/playlists",  label: "Playlists",      icon: ListMusic,     type: null },
];

export function Sidebar() {
  const {
    libraries, adultSettings, scanState, syncState, resetConfig,
  } = useAppStore();
  const navigate = useNavigate();

  // Read from tauri.conf.json so the badge can never drift from the real build.
  const [version, setVersion] = useState("");
  const [showAddBookmarkModal, setShowAddBookmarkModal] = useState(false);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  const configuredTypes = new Set(libraries.map((l) => l.type));
  const isScanning = scanState.status === "scanning";

  const visibleItems = NAV_ITEMS.filter((item) => {
    if (!item.type) return true;
    if (!configuredTypes.has(item.type as any)) return false;
    if (item.type === "adult" && adultSettings.hidden) return false;
    return true;
  });

  return (
    <aside className="w-56 flex-shrink-0 bg-surface border-r border-border flex flex-col h-full">
      {/* Logo */}
      <div className="px-6 py-5 border-b border-border">
        <h1 className="font-display text-2xl text-accent tracking-widest">RCLONEFLIX</h1>
        {/* Sync indicator */}
        <div className="flex items-center gap-1.5 mt-1">
          {syncState.lastSyncAt
            ? <><Cloud size={10} className="text-teal" /><span className="text-teal font-body text-xs">Synced</span></>
            : <><CloudOff size={10} className="text-subtle" /><span className="text-subtle font-body text-xs">Local only</span></>}
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const isAdult = item.type === "adult";
          const adultLocked = isAdult && adultSettings.pinEnabled && !adultSettings.unlocked;

          return (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-all group ${
                  isActive
                    ? "bg-panel text-accent border-l-2 border-accent pl-2.5"
                    : "text-subtle hover:text-text hover:bg-panel/60"
                }`
              }
            >
              <Icon size={16} className="flex-shrink-0" />
              <span className="truncate flex-1">{item.label}</span>
              {adultLocked && <Lock size={11} className="text-subtle flex-shrink-0" />}
            </NavLink>
          );
        })}
      </nav>

      {/* Bottom actions */}
      <div className="px-3 pb-4 pt-2 border-t border-border space-y-1">
        <NavLink
          to="/livetv"
          className={({ isActive }) =>
            `w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-body text-xs font-semibold transition-all border mb-1.5 shadow-sm ${
              isActive
                ? "bg-amber-500 text-void border-amber-500"
                : "text-amber-400 hover:bg-amber-400/15 border-amber-400/25 bg-amber-400/5"
            }`
          }
          title="Live TV & IPTV: Apollo Group TV & M3U Live Channels / On-Demand"
        >
          <Tv size={15} />
          <span>Live TV & IPTV</span>
        </NavLink>

        <NavLink
          to="/directplay"
          className={({ isActive }) =>
            `w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-body text-xs font-semibold transition-all border mb-1.5 shadow-sm ${
              isActive
                ? "bg-accent text-void border-accent shadow-accent-glow"
                : "text-accent hover:bg-accent/15 border-accent/25 bg-accent/5"
            }`
          }
          title="DirectPlay & Streams: Stream on-demand, match metadata, or crawl bookmarks"
        >
          <Globe size={15} />
          <span>DirectPlay & Streams</span>
        </NavLink>

        <button
          onClick={() => scanAllLibraries()}
          disabled={isScanning}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm text-subtle hover:text-text hover:bg-panel/60 transition-all disabled:opacity-50"
        >
          <RefreshCw size={16} className={isScanning ? "animate-spin" : ""} />
          {isScanning ? `Scanning...` : "Scan Libraries"}
        </button>

        <NavLink
          to="/settings"
          className={({ isActive }) =>
            `flex items-center gap-3 px-3 py-2.5 rounded-lg font-body text-sm transition-all ${
              isActive ? "bg-panel text-accent" : "text-subtle hover:text-text hover:bg-panel/60"
            }`
          }
        >
          <Settings size={16} />
          Settings
        </NavLink>

        <button
          onClick={() => {
            if (confirm("Reset all config? This cannot be undone.")) {
              resetConfig();
              navigate("/setup");
            }
          }}
          className="w-full flex items-center gap-3 px-3 py-2 text-subtle/50 hover:text-danger hover:bg-danger/10 transition-all font-body text-xs rounded-lg"
        >
          Reset Setup
        </button>

        <div className="pt-2 px-3 text-center border-t border-white/5">
          <span className="font-mono text-[11px] font-bold text-accent/80 bg-accent/10 px-2 py-0.5 rounded-full border border-accent/20">
            v{version || "—"}
          </span>
        </div>
      </div>
      <AddStreamBookmarkModal
        isOpen={showAddBookmarkModal}
        onClose={() => setShowAddBookmarkModal(false)}
      />
    </aside>
  );
}
