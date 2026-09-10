import React, { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  ListMusic,
  Plus,
  Play,
  Trash2,
  Music,
  Film,
  Layers,
  Sparkles,
} from "lucide-react";
import { useAppStore, selectPlaylistItems, type Playlist } from "../../store/appStore";
import { useArtwork } from "../../lib/artwork";
import { useToastStore } from "../../store/toastStore";

export function PlaylistsPage() {
  const navigate = useNavigate();
  const playlists = useAppStore((s) => s.playlists);
  const mediaItems = useAppStore((s) => s.mediaItems);
  const deletePlaylist = useAppStore((s) => s.deletePlaylist);
  const createPlaylist = useAppStore((s) => s.createPlaylist);
  const addToast = useToastStore((s) => s.addToast);

  const [activeTab, setActiveTab] = useState<"all" | "music" | "video">("all");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newType, setNewType] = useState<"music" | "video" | "mixed">("mixed");

  const playlistList = useMemo(() => {
    const list = Object.values(playlists);
    if (activeTab === "all") return list.sort((a, b) => b.updatedAt - a.updatedAt);
    return list.filter((p) => p.type === activeTab).sort((a, b) => b.updatedAt - a.updatedAt);
  }, [playlists, activeTab]);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const id = createPlaylist(name, newType, newDesc.trim() || undefined);
    setNewName("");
    setNewDesc("");
    setShowCreateModal(false);
    addToast(`Created playlist "${name}"`, "success", 3000);
    navigate(`/playlist/${id}`);
  };

  const handleDelete = (e: React.MouseEvent, pl: Playlist) => {
    e.stopPropagation();
    if (window.confirm(`Are you sure you want to delete "${pl.name}"?`)) {
      deletePlaylist(pl.id);
      addToast(`Deleted "${pl.name}"`, "info", 3000);
    }
  };

  const handlePlayPlaylist = (e: React.MouseEvent, pl: Playlist) => {
    e.stopPropagation();
    const items = selectPlaylistItems(pl, mediaItems);
    if (items.length === 0) {
      addToast("Playlist is empty", "info", 3000);
      return;
    }

    if (pl.type === "music" || items.every((i) => i.libraryType === "music")) {
      window.dispatchEvent(
        new CustomEvent("rcloneflix:play-audio", {
          detail: { playlist: items, playlistIndex: 0 },
        })
      );
    } else {
      navigate("/play/video", { state: { item: items[0] } });
    }
  };

  return (
    <div className="p-8 max-w-7xl mx-auto min-h-screen">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="font-display text-4xl text-bright tracking-wide flex items-center gap-3">
            <ListMusic className="text-accent" size={36} />
            PLAYLISTS
          </h1>
          <p className="text-subtle font-body text-sm mt-1">
            Custom mixes, queues, and favorites synced across your devices
          </p>
        </div>

        <button
          onClick={() => setShowCreateModal(true)}
          className="btn-primary flex items-center gap-2 px-5 py-2.5 self-start sm:self-auto"
        >
          <Plus size={18} />
          New Playlist
        </button>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 mb-6 border-b border-white/10 pb-3">
        {(["all", "music", "video"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 rounded-xl text-xs font-semibold capitalize transition-colors ${
              activeTab === tab
                ? "bg-accent text-void"
                : "text-white/60 hover:text-white bg-white/5 hover:bg-white/10"
            }`}
          >
            {tab === "all" ? "All Playlists" : `${tab} Playlists`}
          </button>
        ))}
      </div>

      {/* Grid */}
      {playlistList.length === 0 ? (
        <div className="text-center py-20 bg-white/5 rounded-2xl border border-white/10 max-w-md mx-auto p-8">
          <Layers size={48} className="mx-auto text-subtle/40 mb-3" />
          <h3 className="font-heading font-semibold text-lg text-white mb-1">No playlists yet</h3>
          <p className="text-subtle font-body text-xs mb-5">
            Create custom video queues or music albums that automatically sync to remote backup.
          </p>
          <button
            onClick={() => setShowCreateModal(true)}
            className="btn-primary inline-flex items-center gap-2 px-5 py-2 text-xs"
          >
            <Plus size={16} />
            Create Your First Playlist
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          {playlistList.map((pl) => (
            <PlaylistCard
              key={pl.id}
              playlist={pl}
              onClick={() => navigate(`/playlist/${pl.id}`)}
              onPlay={(e) => handlePlayPlaylist(e, pl)}
              onDelete={(e) => handleDelete(e, pl)}
            />
          ))}
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in">
          <div
            className="w-full max-w-md bg-neutral-900 border border-white/15 rounded-2xl shadow-2xl p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-heading font-bold text-xl text-white mb-4">Create Playlist</h3>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase text-white/60 mb-1.5">
                  Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Summer Roadtrip, Weekend Movies"
                  autoFocus
                  className="w-full px-3 py-2 text-sm rounded-xl bg-white/5 border border-white/15 text-white placeholder-white/40 focus:outline-none focus:border-accent"
                />
              </div>

              <div>
                <label className="block text-xs font-mono uppercase text-white/60 mb-1.5">
                  Description (Optional)
                </label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="A short note about this playlist…"
                  className="w-full px-3 py-2 text-sm rounded-xl bg-white/5 border border-white/15 text-white placeholder-white/40 focus:outline-none focus:border-accent"
                />
              </div>

              <div>
                <label className="block text-xs font-mono uppercase text-white/60 mb-1.5">
                  Type
                </label>
                <div className="flex items-center gap-2">
                  {(["mixed", "music", "video"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setNewType(t)}
                      className={`flex-1 py-2 text-xs font-medium rounded-xl capitalize border transition-colors ${
                        newType === t
                          ? "bg-accent text-void font-bold border-accent"
                          : "bg-white/5 border-white/10 text-white/60 hover:text-white"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="submit"
                  disabled={!newName.trim()}
                  className="btn-primary flex-1 py-2.5 text-xs disabled:opacity-50"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="btn-secondary px-5 py-2.5 text-xs"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function PlaylistCard({
  playlist,
  onClick,
  onPlay,
  onDelete,
}: {
  playlist: Playlist;
  onClick: () => void;
  onPlay: (e: React.MouseEvent) => void;
  onDelete: (e: React.MouseEvent) => void;
}) {
  const mediaItems = useAppStore((s) => s.mediaItems);
  const items = selectPlaylistItems(playlist, mediaItems);
  const firstPoster = items[0]?.posterUrl;
  const posterSrc = useArtwork(firstPoster);

  return (
    <motion.div
      whileHover={{ y: -4 }}
      onClick={onClick}
      className="group relative bg-card border border-white/10 hover:border-accent/40 rounded-2xl overflow-hidden cursor-pointer shadow-lg transition-all flex flex-col"
    >
      {/* Thumbnail Area */}
      <div className="relative aspect-video w-full bg-void overflow-hidden flex items-center justify-center">
        {posterSrc ? (
          <img
            src={posterSrc}
            alt={playlist.name}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-white/5">
            {playlist.type === "music" ? (
              <Music size={40} className="text-white/20" />
            ) : playlist.type === "video" ? (
              <Film size={40} className="text-white/20" />
            ) : (
              <Layers size={40} className="text-white/20" />
            )}
          </div>
        )}

        {/* Play Overlay */}
        {items.length > 0 && (
          <button
            onClick={onPlay}
            title="Play Playlist"
            className="absolute right-3 bottom-3 w-10 h-10 rounded-full bg-accent text-void flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transform translate-y-2 group-hover:translate-y-0 transition-all hover:scale-110 active:scale-95"
          >
            <Play size={18} fill="currentColor" className="ml-0.5" />
          </button>
        )}

        {/* Type Badge */}
        <span className="absolute top-3 left-3 text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-md text-white/80 border border-white/10">
          {playlist.type}
        </span>
      </div>

      {/* Content */}
      <div className="p-4 flex-1 flex flex-col justify-between">
        <div>
          <h3 className="font-heading font-semibold text-white text-base truncate group-hover:text-accent transition-colors">
            {playlist.name}
          </h3>
          {playlist.description && (
            <p className="text-subtle font-body text-xs line-clamp-1 mt-0.5">
              {playlist.description}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between mt-4 pt-3 border-t border-white/5">
          <span className="text-subtle font-body text-xs">
            {playlist.itemIds.length} {playlist.itemIds.length === 1 ? "item" : "items"}
          </span>
          <button
            onClick={onDelete}
            title="Delete Playlist"
            className="p-1 rounded text-white/30 hover:text-red-400 hover:bg-white/5 transition-colors opacity-0 group-hover:opacity-100"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
