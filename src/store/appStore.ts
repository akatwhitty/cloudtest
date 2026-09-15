import { create } from "zustand";
import { persist } from "zustand/middleware";

export type LibraryType = "movies" | "tv" | "music" | "audiobooks" | "books" | "adult" | "photos";

// ─── Photo Vault ─────────────────────────────────────────────────────────────

export type PhotoStorageMode = "compressed" | "original" | "both";

export type GalleryPhoto = {
  id: string;
  arweaveId?: string;
  arweaveUrl?: string;
  remotePath?: string;
  remoteOriginalPath?: string;
  remotePreviewPath?: string;
  storageMode?: PhotoStorageMode;
  filename: string;
  sizeBytes: number;
  originalSizeBytes?: number;
  width?: number;
  height?: number;
  caption?: string;
  isAdult: boolean;
  uploadedAt: number;
};

export type PhotoGallery = {
  id: string;
  title: string;
  description?: string;
  coverPhotoId?: string;
  isAdult: boolean;
  photos: GalleryPhoto[];
  storageMode?: PhotoStorageMode;
  remoteBackupType?: "none" | "original" | "compressed";
  remoteName?: string;
  remotePath?: string;
  createdAt: number;
  updatedAt: number;
};

export type Library = {
  id: string;
  name: string;
  type: LibraryType;
  remotePaths: string[];  // one or more remote paths for this library
};

export type RcloneRemote = {
  name: string;
  type: string;
};

// ─── Media Items ──────────────────────────────────────────────────────────────

export type MediaItem = {
  id: string;
  libraryId: string;
  libraryType: LibraryType;
  remotePath: string;
  filename: string;
  title: string;
  year?: number;
  posterUrl?: string;
  backdropUrl?: string;
  thumbUrl?: string;
  overview?: string;
  rating?: number;
  genres?: string[];
  duration?: number;
  metadataId?: string;
  metadataSource?: "cinemeta" | "tmdb" | "musicbrainz" | "openlibrary" | "audnexus" | "theporndb" | "manual" | "itunes" | "deezer";
  metadataConfidence?: "high" | "low" | "manual";
  addedAt: number;
  lastScannedAt: number;
  // TV
  season?: number;
  episode?: number;
  episodeTitle?: string;
  showTitle?: string;
  showId?: string;       // tmdb show id
  showPosterUrl?: string;
  showBackdropUrl?: string;
  showOverview?: string;
  // Music
  artist?: string;
  album?: string;
  trackNumber?: number;
  // Books
  author?: string;
  // Web Stream Bookmarking (Feature 1)
  isSourceBookmark?: boolean;
  sourceUrl?: string;
  sourceProvider?: string;
};

// ─── TV Show grouping ─────────────────────────────────────────────────────────

export type TvEpisode = MediaItem & {
  season: number;
  episode: number;
};

export type TvSeason = {
  seasonNumber: number;
  episodes: TvEpisode[];
  posterUrl?: string;
};

export type TvShow = {
  showId: string;         // tmdb id or derived from title
  title: string;
  posterUrl?: string;
  backdropUrl?: string;
  overview?: string;
  rating?: number;
  year?: number;
  libraryId: string;
  seasons: Record<number, TvSeason>;
  episodeCount: number;
};

// ─── Watch Progress ───────────────────────────────────────────────────────────

export type WatchProgress = {
  itemId: string;
  position: number;       // seconds/ms for video/audio; 0 for epub (use cfi)
  duration: number;
  completed: boolean;
  lastWatchedAt: number;
  cfi?: string;           // epubjs CFI string for epub resume
};

// ─── Scan State ───────────────────────────────────────────────────────────────

export type ScanStatus = "idle" | "scanning" | "error";

export type ScanState = {
  status: ScanStatus;
  currentLibrary?: string;
  progress?: number;
  lastScanAt?: number;
  lastError?: string;
  newItemsFound: number;
};

// ─── Adult Settings ───────────────────────────────────────────────────────────

export type AdultSettings = {
  hidden: boolean;
  pinEnabled: boolean;
  pinHash: string;
  pinLength: 4 | 5 | 6;
  unlocked: boolean;
};

// ─── Google / Sync ────────────────────────────────────────────────────────────

export type GoogleAccount = {
  email: string;
  displayName: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export type SyncState = {
  lastSyncAt?: number;
  syncing: boolean;
  error?: string;
};

// ─── Playlists & Favorites ───────────────────────────────────────────────────

export type Playlist = {
  id: string;
  name: string;
  description?: string;
  type: "music" | "video" | "mixed";
  itemIds: string[];
  createdAt: number;
  updatedAt: number;
};

// ─── App Config ───────────────────────────────────────────────────────────────

/** ISO 639-2/B code (e.g. "eng") or plain name used to auto-pick an audio track. */
export type PlaybackSettings = {
  preferredAudioLanguage: string;
  preferredSubtitleLanguage: string;
  /** "auto" probes for multiple audio tracks and uses VLC only when needed. */
  videoEngine: "auto" | "vlc" | "html5";
};

export type AppConfig = {
  tmdbApiKey: string;
  thePornDbApiKey: string;
  googleClientId: string;
  rcloneConfigPath: string;
  rcloneConfigContent: string;  // actual file content for Drive sync
  remotes: RcloneRemote[];
  libraries: Library[];
  setupComplete: boolean;
  googleAccount: GoogleAccount | null;
  playback: PlaybackSettings;
  localStorageCapMb: number; // local cache cap in MB, defaults to 200 MB
  artworkRemoteMirrorEnabled: boolean; // mirror covers to remote
};

type AppStore = AppConfig & {
  mediaItems: Record<string, MediaItem>;
  watchProgress: Record<string, WatchProgress>;
  playlists: Record<string, Playlist>;
  favorites: Record<string, number>; // itemId -> favoritedAt timestamp
  galleries: Record<string, PhotoGallery>;
  scanState: ScanState;
  adultSettings: AdultSettings;
  syncState: SyncState;

  // Config
  setTmdbApiKey: (key: string) => void;
  setThePornDbApiKey: (key: string) => void;
  setGoogleClientId: (id: string) => void;
  setRcloneConfigPath: (path: string) => void;
  setRcloneConfigContent: (content: string) => void;
  setRemotes: (remotes: RcloneRemote[]) => void;
  setLibraries: (libraries: Library[]) => void;
  addLibrary: (lib: Library) => void;
  removeLibrary: (id: string) => void;
  updateLibrary: (id: string, updates: Partial<Library>) => void;
  completeSetup: () => void;
  setGoogleAccount: (account: GoogleAccount | null) => void;
  setPlaybackSettings: (updates: Partial<PlaybackSettings>) => void;
  setLocalStorageCapMb: (mb: number) => void;
  setArtworkRemoteMirrorEnabled: (enabled: boolean) => void;
  resetConfig: () => void;
  importConfig: (config: Partial<AppConfig> & {
    mediaItems?: Record<string, MediaItem>;
    watchProgress?: Record<string, WatchProgress>;
    playlists?: Record<string, Playlist>;
    favorites?: Record<string, number>;
    galleries?: Record<string, PhotoGallery>;
  }) => void;

  // Photo Galleries
  upsertGallery: (gallery: PhotoGallery) => void;
  removeGallery: (id: string) => void;
  addPhotoToGallery: (galleryId: string, photo: GalleryPhoto) => void;
  removePhotoFromGallery: (galleryId: string, photoId: string) => void;

  // Media
  upsertMediaItem: (item: MediaItem) => void;
  removeMediaItem: (id: string) => void;
  bulkUpsertMediaItems: (items: MediaItem[]) => void;
  updateItemMetadata: (id: string, updates: Partial<MediaItem>) => void;
  clearLibraryItems: (libraryId: string) => void;

  // Watch Progress
  updateWatchProgress: (progress: WatchProgress) => void;
  markCompleted: (itemId: string) => void;
  clearProgress: (itemId: string) => void;

  // Playlists
  createPlaylist: (
    name: string,
    type?: "music" | "video" | "mixed",
    description?: string,
    initialItemIds?: string[]
  ) => string;
  updatePlaylist: (id: string, updates: Partial<Omit<Playlist, "id" | "createdAt">>) => void;
  setPlaylist: (playlist: Playlist) => void;
  deletePlaylist: (id: string) => void;
  addToPlaylist: (playlistId: string, itemIds: string | string[]) => void;
  removeFromPlaylist: (playlistId: string, itemId: string) => void;
  reorderPlaylist: (playlistId: string, itemIds: string[]) => void;

  // Favorites
  toggleFavorite: (itemId: string) => boolean;
  setFavorite: (itemId: string, favoritedAt?: number | null) => void;

  // Scan
  setScanState: (state: Partial<ScanState>) => void;
  resetScanState: () => void;

  // Adult
  setAdultHidden: (hidden: boolean) => void;
  setAdultPin: (pinHash: string, length: 4 | 5 | 6) => void;
  setAdultPinEnabled: (enabled: boolean) => void;
  setAdultUnlocked: (unlocked: boolean) => void;
  clearAdultPin: () => void;

  // Sync
  setSyncState: (state: Partial<SyncState>) => void;
};

const defaultAdultSettings: AdultSettings = {
  hidden: false, pinEnabled: false, pinHash: "", pinLength: 4, unlocked: false,
};

const defaultScanState: ScanState = { status: "idle", newItemsFound: 0 };

const defaultPlayback: PlaybackSettings = {
  preferredAudioLanguage: "eng",
  preferredSubtitleLanguage: "",
  videoEngine: "auto",
};

const defaultConfig: AppConfig = {
  tmdbApiKey: "", thePornDbApiKey: "", googleClientId: "", rcloneConfigPath: "",
  rcloneConfigContent: "", remotes: [], libraries: [],
  setupComplete: false, googleAccount: null,
  playback: defaultPlayback,
  localStorageCapMb: 200,
  artworkRemoteMirrorEnabled: true,
};

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      ...defaultConfig,
      mediaItems: {},
      watchProgress: {},
      playlists: {},
      favorites: {},
      galleries: {},
      scanState: defaultScanState,
      adultSettings: defaultAdultSettings,
      syncState: { syncing: false },

      setTmdbApiKey: (key) => set({ tmdbApiKey: key }),
      setThePornDbApiKey: (key) => set({ thePornDbApiKey: key }),
      setGoogleClientId: (id) => set({ googleClientId: id }),
      setRcloneConfigPath: (path) => set({ rcloneConfigPath: path }),
      setRcloneConfigContent: (content) => set({ rcloneConfigContent: content }),
      setRemotes: (remotes) => set({ remotes }),
      setLibraries: (libraries) => set({ libraries }),
      addLibrary: (lib) => set((s) => ({ libraries: [...s.libraries, lib] })),
      removeLibrary: (id) => set((s) => ({ libraries: s.libraries.filter((l) => l.id !== id) })),
      updateLibrary: (id, updates) =>
        set((s) => ({ libraries: s.libraries.map((l) => l.id === id ? { ...l, ...updates } : l) })),
      completeSetup: () => set({ setupComplete: true }),
      setGoogleAccount: (account) => set({ googleAccount: account }),
      setPlaybackSettings: (updates) =>
        set((s) => ({ playback: { ...s.playback, ...updates } })),
      setLocalStorageCapMb: (localStorageCapMb) => set({ localStorageCapMb }),
      setArtworkRemoteMirrorEnabled: (artworkRemoteMirrorEnabled) => set({ artworkRemoteMirrorEnabled }),
      resetConfig: () => set({
        ...defaultConfig,
        mediaItems: {},
        watchProgress: {},
        playlists: {},
        favorites: {},
        galleries: {},
        scanState: defaultScanState,
        adultSettings: defaultAdultSettings,
        syncState: { syncing: false },
      }),
      importConfig: (config) => set((s) => ({
        ...s,
        ...config,
        mediaItems: config.mediaItems ?? s.mediaItems,
        watchProgress: config.watchProgress ?? s.watchProgress,
        playlists: config.playlists ?? s.playlists,
        favorites: config.favorites ?? s.favorites,
        galleries: config.galleries ?? s.galleries,
      })),

      upsertGallery: (gallery) =>
        set((s) => ({
          galleries: { ...s.galleries, [gallery.id]: gallery },
        })),
      removeGallery: (id) =>
        set((s) => {
          const next = { ...s.galleries };
          delete next[id];
          return { galleries: next };
        }),
      addPhotoToGallery: (galleryId, photo) =>
        set((s) => {
          const gallery = s.galleries[galleryId];
          if (!gallery) return s;
          const exists = gallery.photos.some((p) => p.id === photo.id);
          const updatedPhotos = exists
            ? gallery.photos.map((p) => (p.id === photo.id ? photo : p))
            : [...gallery.photos, photo];
          return {
            galleries: {
              ...s.galleries,
              [galleryId]: {
                ...gallery,
                coverPhotoId: gallery.coverPhotoId || photo.id,
                photos: updatedPhotos,
                updatedAt: Date.now(),
              },
            },
          };
        }),
      removePhotoFromGallery: (galleryId, photoId) =>
        set((s) => {
          const gallery = s.galleries[galleryId];
          if (!gallery) return s;
          const updatedPhotos = gallery.photos.filter((p) => p.id !== photoId);
          return {
            galleries: {
              ...s.galleries,
              [galleryId]: {
                ...gallery,
                coverPhotoId:
                  gallery.coverPhotoId === photoId
                    ? updatedPhotos[0]?.id
                    : gallery.coverPhotoId,
                photos: updatedPhotos,
                updatedAt: Date.now(),
              },
            },
          };
        }),

      upsertMediaItem: (item) =>
        set((s) => ({ mediaItems: { ...s.mediaItems, [item.id]: item } })),
      removeMediaItem: (id) =>
        set((s) => { const n = { ...s.mediaItems }; delete n[id]; return { mediaItems: n }; }),
      bulkUpsertMediaItems: (items) =>
        set((s) => {
          const n = { ...s.mediaItems };
          items.forEach((i) => { n[i.id] = i; });
          return { mediaItems: n };
        }),
      updateItemMetadata: (id, updates) =>
        set((s) => ({ mediaItems: { ...s.mediaItems, [id]: { ...s.mediaItems[id], ...updates } } })),
      clearLibraryItems: (libraryId) =>
        set((s) => {
          const n: Record<string, MediaItem> = {};
          Object.values(s.mediaItems).forEach((i) => { if (i.libraryId !== libraryId) n[i.id] = i; });
          return { mediaItems: n };
        }),

      updateWatchProgress: (progress) =>
        set((s) => {
          const next = { ...s.watchProgress, [progress.itemId]: progress };
          const item = s.mediaItems[progress.itemId];
          if (item) {
            const key = getMediaItemDeduplicationKey(item);
            for (const other of Object.values(s.mediaItems)) {
              if (other.id !== progress.itemId && getMediaItemDeduplicationKey(other) === key) {
                next[other.id] = { ...progress, itemId: other.id };
              }
            }
          }
          return { watchProgress: next };
        }),
      markCompleted: (itemId) =>
        set((s) => {
          const next = { ...s.watchProgress };
          const item = s.mediaItems[itemId];
          const key = item ? getMediaItemDeduplicationKey(item) : null;
          const matchingIds = [itemId];
          if (key) {
            for (const other of Object.values(s.mediaItems)) {
              if (other.id !== itemId && getMediaItemDeduplicationKey(other) === key) {
                matchingIds.push(other.id);
              }
            }
          }
          for (const id of matchingIds) {
            if (next[id]) {
              next[id] = { ...next[id], completed: true };
            }
          }
          return { watchProgress: next };
        }),
      clearProgress: (itemId) =>
        set((s) => {
          const next = { ...s.watchProgress };
          const item = s.mediaItems[itemId];
          const key = item ? getMediaItemDeduplicationKey(item) : null;
          const matchingIds = [itemId];
          if (key) {
            for (const other of Object.values(s.mediaItems)) {
              if (other.id !== itemId && getMediaItemDeduplicationKey(other) === key) {
                matchingIds.push(other.id);
              }
            }
          }
          for (const id of matchingIds) {
            delete next[id];
          }
          return { watchProgress: next };
        }),

      createPlaylist: (name, type = "mixed", description, initialItemIds = []) => {
        const id = `pl-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const now = Date.now();
        const playlist: Playlist = {
          id,
          name: name.trim() || "Untitled Playlist",
          description,
          type,
          itemIds: [...initialItemIds],
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({
          playlists: { ...s.playlists, [id]: playlist },
        }));
        return id;
      },
      updatePlaylist: (id, updates) =>
        set((s) => {
          const existing = s.playlists[id];
          if (!existing) return s;
          return {
            playlists: {
              ...s.playlists,
              [id]: {
                ...existing,
                ...updates,
                updatedAt: Date.now(),
              },
            },
          };
        }),
      setPlaylist: (playlist) =>
        set((s) => ({
          playlists: { ...s.playlists, [playlist.id]: playlist },
        })),
      deletePlaylist: (id) =>
        set((s) => {
          const next = { ...s.playlists };
          delete next[id];
          return { playlists: next };
        }),
      addToPlaylist: (playlistId, itemIds) =>
        set((s) => {
          const existing = s.playlists[playlistId];
          if (!existing) return s;
          const idsToAdd = Array.isArray(itemIds) ? itemIds : [itemIds];
          const existingSet = new Set(existing.itemIds);
          const newIds = idsToAdd.filter((id) => !existingSet.has(id));
          if (newIds.length === 0) return s;
          return {
            playlists: {
              ...s.playlists,
              [playlistId]: {
                ...existing,
                itemIds: [...existing.itemIds, ...newIds],
                updatedAt: Date.now(),
              },
            },
          };
        }),
      removeFromPlaylist: (playlistId, itemId) =>
        set((s) => {
          const existing = s.playlists[playlistId];
          if (!existing) return s;
          return {
            playlists: {
              ...s.playlists,
              [playlistId]: {
                ...existing,
                itemIds: existing.itemIds.filter((id) => id !== itemId),
                updatedAt: Date.now(),
              },
            },
          };
        }),
      reorderPlaylist: (playlistId, itemIds) =>
        set((s) => {
          const existing = s.playlists[playlistId];
          if (!existing) return s;
          return {
            playlists: {
              ...s.playlists,
              [playlistId]: {
                ...existing,
                itemIds,
                updatedAt: Date.now(),
              },
            },
          };
        }),

      toggleFavorite: (itemId) => {
        let isFav = false;
        set((s) => {
          const next = { ...s.favorites };
          const item = s.mediaItems[itemId];
          const key = item ? getMediaItemDeduplicationKey(item) : null;
          const matchingIds = [itemId];
          if (key) {
            for (const other of Object.values(s.mediaItems)) {
              if (other.id !== itemId && getMediaItemDeduplicationKey(other) === key) {
                matchingIds.push(other.id);
              }
            }
          }

          const currentlyFav = matchingIds.some((id) => Boolean(next[id]));
          if (currentlyFav) {
            for (const id of matchingIds) {
              delete next[id];
            }
            isFav = false;
          } else {
            const now = Date.now();
            for (const id of matchingIds) {
              next[id] = now;
            }
            isFav = true;
          }
          return { favorites: next };
        });
        return isFav;
      },
      setFavorite: (itemId, favoritedAt) =>
        set((s) => {
          const next = { ...s.favorites };
          const item = s.mediaItems[itemId];
          const key = item ? getMediaItemDeduplicationKey(item) : null;
          const matchingIds = [itemId];
          if (key) {
            for (const other of Object.values(s.mediaItems)) {
              if (other.id !== itemId && getMediaItemDeduplicationKey(other) === key) {
                matchingIds.push(other.id);
              }
            }
          }
          if (favoritedAt === null || favoritedAt === undefined) {
            for (const id of matchingIds) {
              delete next[id];
            }
          } else {
            for (const id of matchingIds) {
              next[id] = favoritedAt;
            }
          }
          return { favorites: next };
        }),

      setScanState: (state) => set((s) => ({ scanState: { ...s.scanState, ...state } })),
      resetScanState: () => set({ scanState: defaultScanState }),

      setAdultHidden: (hidden) => set((s) => ({ adultSettings: { ...s.adultSettings, hidden } })),
      setAdultPin: (pinHash, length) =>
        set((s) => ({ adultSettings: { ...s.adultSettings, pinHash, pinLength: length, pinEnabled: true } })),
      setAdultPinEnabled: (enabled) =>
        set((s) => ({ adultSettings: { ...s.adultSettings, pinEnabled: enabled } })),
      setAdultUnlocked: (unlocked) =>
        set((s) => ({ adultSettings: { ...s.adultSettings, unlocked } })),
      clearAdultPin: () =>
        set((s) => ({ adultSettings: { ...s.adultSettings, pinHash: "", pinEnabled: false, unlocked: false } })),

      setSyncState: (state) => set((s) => ({ syncState: { ...s.syncState, ...state } })),
    }),
    {
      name: "rcloneflix-config",
      version: 3,
      migrate: (persistedState: unknown, fromVersion: number) => {
        const state = persistedState as Record<string, unknown>;
        if (fromVersion < 2) {
          // Migrate Library.remotePath → Library.remotePaths
          const libs = (state.libraries ?? []) as Array<Record<string, unknown>>;
          state.libraries = libs.map((lib) => ({
            ...lib,
            remotePaths: (lib.remotePaths as string[] | undefined) ??
              (lib.remotePath ? [lib.remotePath as string] : []),
          }));
        }
        if (fromVersion < 3) {
          state.playback = { ...defaultPlayback, ...(state.playback as object ?? {}) };
        }
        return state as unknown as AppStore;
      },
      // Secrets are deliberately excluded from localStorage and kept in the
      // OS-level Tauri store instead (see lib/secrets.ts). localStorage in a
      // webview is trivially readable and survives uninstall.
      partialize: (s) => {
        const {
          tmdbApiKey: _tmdb,
          thePornDbApiKey: _porn,
          googleAccount: _google,
          rcloneConfigContent: _conf,
          // mediaItems / watchProgress / playlists / favorites live in SQLite (lib/libraryDb.ts).
          // Persisting them here is what put the library against WebKit's
          // localStorage quota in the first place.
          mediaItems: _items,
          watchProgress: _progress,
          playlists: _playlists,
          favorites: _favorites,
          ...rest
        } = s;
        // Cast: persist() types partialize as returning the full state, but
        // omitting keys is exactly the point — they're restored from the
        // Tauri store instead.
        return {
          ...rest,
          adultSettings: { ...s.adultSettings, unlocked: false },
          scanState: { ...s.scanState, status: "idle" as ScanStatus, progress: undefined },
          syncState: { ...s.syncState, syncing: false },
        } as unknown as AppStore;
      },
    }
  )
);

// ─── Selectors ────────────────────────────────────────────────────────────────

// ─── Local Path & Deduplication Helpers ─────────────────────────────────────

export function isLocalPath(path?: string): boolean {
  if (!path) return false;
  // Unix absolute path or home path
  if (path.startsWith("/") || path.startsWith("~") || path.startsWith("./") || path.startsWith("../")) {
    return true;
  }
  // Windows absolute path (e.g., C:\ or C:/ or \\server\share)
  if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\")) {
    return true;
  }
  // If path has no remote prefix before colon
  const colonIndex = path.indexOf(":");
  if (colonIndex === -1) {
    return true;
  }
  // Windows single letter drive like C:
  if (colonIndex === 1 && /^[a-zA-Z]$/.test(path.slice(0, 1))) {
    return true;
  }
  return false;
}

export function isLocalItem(item?: MediaItem): boolean {
  if (!item) return false;
  return isLocalPath(item.remotePath);
}

function normalizeKeyStr(str?: string): string {
  if (!str) return "";
  return str
    .toLowerCase()
    .replace(/['".,_\-\(\)\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Computes a deduplication fingerprint for a media item.
 * Items referring to the same content share the same fingerprint.
 */
export function getMediaItemDeduplicationKey(item: MediaItem): string {
  // 1. TV episode: show + season + episode
  // NOTE: For TV, metadataId is the SERIES ID (e.g. IMDb tt0944947 or TMDb 1399).
  // All episodes of a series share this metadataId, so TV episodes must be
  // distinguished by show + season + episode (or filename) so distinct episodes are never merged.
  if (item.libraryType === "tv") {
    const show = normalizeKeyStr(item.showTitle || item.title);
    if (item.episode !== undefined) {
      const season = item.season ?? 1;
      return `tv:ep:${show}:s${season}:e${item.episode}`;
    }
    return `tv:ep:${show}:${item.filename.toLowerCase().trim()}`;
  }

  // 2. Music track: artist + album + (trackNumber or title or filename)
  // NOTE: For music, iTunes / Deezer metadataId is often the ALBUM collectionId.
  // Tracks must be distinguished by trackNumber or track title so songs are not collapsed into 1.
  if (item.libraryType === "music") {
    const artist = normalizeKeyStr(item.artist);
    const album = normalizeKeyStr(item.album);
    const trackNum = item.trackNumber ? `trk:${item.trackNumber}` : "";
    const title = normalizeKeyStr(item.title);
    if (artist && (album || trackNum)) {
      return `music:${artist}:${album}:${trackNum || title || item.filename.toLowerCase().trim()}`;
    }
    return `music:${artist || "unknown"}:${album || "unknown"}:${item.filename.toLowerCase().trim()}`;
  }

  // 3. Audiobooks / Books: author + book title + filename/chapter
  // NOTE: Audiobooks often have multiple chapter files for the same book (same OpenLibrary metadataId).
  // Chapters must be kept distinct.
  if (item.libraryType === "books" || item.libraryType === "audiobooks") {
    const author = normalizeKeyStr(item.author || item.artist) || "unknown";
    const title = normalizeKeyStr(item.album || item.title) || "unknown";
    const file = item.filename.toLowerCase().trim();
    return `${item.libraryType}:${author}:${title}:${file}`;
  }

  // 4. Standalone media (Movies / Adult): Matched online metadata identifier (Cinemeta / TMDb / ThePornDB)
  if (item.metadataId && item.metadataSource) {
    return `${item.libraryType}:meta:${item.metadataSource}:${item.metadataId}`;
  }

  // 5. Fallback for Movies / Adult / Unmatched: title + year (or title)
  const normTitle = normalizeKeyStr(item.title);
  if (normTitle) {
    const yearStr = item.year ? `:${item.year}` : "";
    return `${item.libraryType}:title:${normTitle}${yearStr}`;
  }

  // 6. Absolute Fallback to filename
  return `${item.libraryType}:file:${item.filename.toLowerCase().trim()}`;
}

/**
 * Merges two duplicate items, preferring fields from `preferred` while inheriting
 * any richer metadata present in `secondary`.
 */
export function mergeMediaItems(preferred: MediaItem, secondary: MediaItem): MediaItem {
  return {
    ...secondary,
    ...preferred,
    posterUrl: preferred.posterUrl || secondary.posterUrl,
    backdropUrl: preferred.backdropUrl || secondary.backdropUrl,
    thumbUrl: preferred.thumbUrl || secondary.thumbUrl,
    overview: preferred.overview || secondary.overview,
    rating: preferred.rating || secondary.rating,
    genres: (preferred.genres && preferred.genres.length > 0) ? preferred.genres : secondary.genres,
    duration: preferred.duration || secondary.duration,
    year: preferred.year || secondary.year,
    metadataId: preferred.metadataId || secondary.metadataId,
    metadataSource: preferred.metadataSource || secondary.metadataSource,
    metadataConfidence: preferred.metadataConfidence || secondary.metadataConfidence,
    episodeTitle: preferred.episodeTitle || secondary.episodeTitle,
    showTitle: preferred.showTitle || secondary.showTitle,
    showPosterUrl: preferred.showPosterUrl || secondary.showPosterUrl,
    showBackdropUrl: preferred.showBackdropUrl || secondary.showBackdropUrl,
    showOverview: preferred.showOverview || secondary.showOverview,
    artist: preferred.artist || secondary.artist,
    album: preferred.album || secondary.album,
    trackNumber: preferred.trackNumber || secondary.trackNumber,
    author: preferred.author || secondary.author,
  };
}

/**
 * Deduplicates a list of media items.
 * If duplicate items are detected (same content across local and remote sources),
 * the LOCAL version is always preferred and returned in the unified view.
 */
export function deduplicateMediaItems(items: MediaItem[]): MediaItem[] {
  const map = new Map<string, MediaItem>();

  for (const item of items) {
    const key = getMediaItemDeduplicationKey(item);
    const existing = map.get(key);

    if (!existing) {
      map.set(key, item);
      continue;
    }

    const itemIsLocal = isLocalItem(item);
    const existingIsLocal = isLocalItem(existing);

    if (itemIsLocal && !existingIsLocal) {
      // Local version supersedes remote duplicate
      map.set(key, mergeMediaItems(item, existing));
    } else if (!itemIsLocal && existingIsLocal) {
      // Keep existing local version, inherit any new metadata
      map.set(key, mergeMediaItems(existing, item));
    } else {
      // Both local or both remote: prefer higher confidence or newer item
      const preferNew =
        (item.metadataConfidence === "high" && existing.metadataConfidence !== "high") ||
        (item.posterUrl && !existing.posterUrl) ||
        item.addedAt > existing.addedAt;
      if (preferNew) {
        map.set(key, mergeMediaItems(item, existing));
      } else {
        map.set(key, mergeMediaItems(existing, item));
      }
    }
  }

  return Array.from(map.values());
}

// ─── Selectors ────────────────────────────────────────────────────────────────

export function selectItemsByLibrary(items: Record<string, MediaItem>, libraryId: string): MediaItem[] {
  const raw = Object.values(items).filter((i) => i.libraryId === libraryId);
  return deduplicateMediaItems(raw).sort((a, b) => b.addedAt - a.addedAt);
}

export function selectRecentlyAdded(items: Record<string, MediaItem>, libraryId: string, limit = 20): MediaItem[] {
  return selectItemsByLibrary(items, libraryId).slice(0, limit);
}

export function selectInProgress(
  items: Record<string, MediaItem>,
  progress: Record<string, WatchProgress>,
  limit = 20
): (MediaItem & { progress: WatchProgress })[] {
  const deduped = deduplicateMediaItems(Object.values(items));
  const keyToPreferred = new Map<string, MediaItem>();
  for (const item of deduped) {
    keyToPreferred.set(getMediaItemDeduplicationKey(item), item);
  }

  const result: (MediaItem & { progress: WatchProgress })[] = [];
  const seenIds = new Set<string>();

  const sortedProgress = Object.values(progress)
    .filter((p) => !p.completed && p.position > 30 && items[p.itemId])
    .sort((a, b) => b.lastWatchedAt - a.lastWatchedAt);

  for (const p of sortedProgress) {
    const raw = items[p.itemId];
    if (!raw) continue;
    const preferred = keyToPreferred.get(getMediaItemDeduplicationKey(raw)) ?? raw;
    if (!seenIds.has(preferred.id)) {
      seenIds.add(preferred.id);
      result.push({ ...preferred, progress: p });
    }
  }

  return result.slice(0, limit);
}

// ─── Music hierarchy ──────────────────────────────────────────────────────────

export type MusicAlbum = {
  name: string;
  artistName: string;
  year?: number;
  posterUrl?: string;
  tracks: MediaItem[];
};

export type MusicArtist = {
  name: string;
  posterUrl?: string;
  albums: Record<string, MusicAlbum>;
  albumCount: number;
  trackCount: number;
};

export function selectMusicArtists(items: Record<string, MediaItem>, libraryId?: string): MusicArtist[] {
  const rawTracks = Object.values(items).filter(
    (i) => (libraryId ? i.libraryId === libraryId : true) && (i.libraryType === "music" || i.libraryType === "audiobooks")
  );
  const tracks = deduplicateMediaItems(rawTracks);
  const artistMap: Record<string, MusicArtist> = {};
  for (const track of tracks) {
    const artistName = track.artist ?? "Unknown Artist";
    const albumName = track.album ?? "Unknown Album";
    if (!artistMap[artistName]) {
      artistMap[artistName] = { name: artistName, posterUrl: undefined, albums: {}, albumCount: 0, trackCount: 0 };
    }
    const artist = artistMap[artistName];
    if (!artist.albums[albumName]) {
      artist.albums[albumName] = { name: albumName, artistName, year: track.year, posterUrl: track.posterUrl, tracks: [] };
      artist.albumCount++;
    } else {
      if (!artist.albums[albumName].posterUrl && track.posterUrl) {
        artist.albums[albumName].posterUrl = track.posterUrl;
      }
      if (!artist.albums[albumName].year && track.year) {
        artist.albums[albumName].year = track.year;
      }
    }
    // Use first available poster as the artist image
    if (!artist.posterUrl && track.posterUrl) artist.posterUrl = track.posterUrl;
    artist.albums[albumName].tracks.push(track);
    artist.albums[albumName].tracks.sort((a, b) => (a.trackNumber ?? 999) - (b.trackNumber ?? 999));
    artist.trackCount++;
  }
  return Object.values(artistMap).sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Audiobook hierarchy ──────────────────────────────────────────────────────

export type AudiobookGroup = {
  id: string;
  title: string;
  author?: string;
  year?: number;
  posterUrl?: string;
  overview?: string;
  libraryId: string;
  tracks: MediaItem[];
};

export function selectAudiobooks(items: Record<string, MediaItem>, libraryId?: string): AudiobookGroup[] {
  const rawBooks = Object.values(items).filter(
    (i) => (libraryId ? i.libraryId === libraryId : true) && (i.libraryType === "audiobooks" || i.libraryType === "books")
  );
  const books = deduplicateMediaItems(rawBooks);
  const groupMap: Record<string, AudiobookGroup> = {};

  for (const item of books) {
    const key = item.album || item.showTitle || item.title;
    if (!groupMap[key]) {
      groupMap[key] = {
        id: item.id,
        title: key,
        author: item.author || item.artist,
        year: item.year,
        posterUrl: item.posterUrl,
        overview: item.overview,
        libraryId: item.libraryId,
        tracks: [],
      };
    }
    const group = groupMap[key];
    if (!group.posterUrl && item.posterUrl) group.posterUrl = item.posterUrl;
    if (!group.author && (item.author || item.artist)) group.author = item.author || item.artist;
    group.tracks.push(item);
  }

  for (const group of Object.values(groupMap)) {
    group.tracks.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));
  }

  return Object.values(groupMap).sort((a, b) => a.title.localeCompare(b.title));
}

// Group TV episodes into Show -> Season -> Episode hierarchy
export function selectTvShows(items: Record<string, MediaItem>, libraryId?: string): TvShow[] {
  const rawEpisodes = Object.values(items).filter(
    (i) => (libraryId ? i.libraryId === libraryId : true) && i.libraryType === "tv"
  ) as TvEpisode[];

  const episodes = deduplicateMediaItems(rawEpisodes) as TvEpisode[];
  const showMap: Record<string, TvShow> = {};

  for (const ep of episodes) {
    const showKey = normalizeKeyStr(ep.showTitle) || ep.showId || ep.title;
    if (!showMap[showKey]) {
      showMap[showKey] = {
        showId: ep.showId ?? showKey,
        title: ep.showTitle ?? ep.title,
        posterUrl: ep.showPosterUrl ?? ep.posterUrl,
        backdropUrl: ep.showBackdropUrl ?? ep.backdropUrl,
        overview: ep.showOverview ?? ep.overview,
        rating: ep.rating,
        year: ep.year,
        libraryId: ep.libraryId,
        seasons: {},
        episodeCount: 0,
      };
    } else {
      const show = showMap[showKey];
      if (!show.posterUrl && (ep.showPosterUrl || ep.posterUrl)) {
        show.posterUrl = ep.showPosterUrl || ep.posterUrl;
      }
      if (!show.backdropUrl && (ep.showBackdropUrl || ep.backdropUrl)) {
        show.backdropUrl = ep.showBackdropUrl || ep.backdropUrl;
      }
      if (!show.overview && (ep.showOverview || ep.overview)) {
        show.overview = ep.showOverview || ep.overview;
      }
      if (!show.year && ep.year) show.year = ep.year;
      if (ep.showId && (!show.showId || show.showId === showKey)) {
        show.showId = ep.showId;
      }
      if (ep.showTitle && show.title !== ep.showTitle) {
        show.title = ep.showTitle;
      }
    }
    const show = showMap[showKey];
    const seasonNum = ep.season ?? 1;
    if (!show.seasons[seasonNum]) {
      show.seasons[seasonNum] = { seasonNumber: seasonNum, episodes: [] };
    }
    show.seasons[seasonNum].episodes.push(ep);
    show.seasons[seasonNum].episodes.sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
    show.episodeCount++;
  }

  return Object.values(showMap).sort((a, b) => a.title.localeCompare(b.title));
}

export function isItemFavorited(
  item: MediaItem,
  favorites: Record<string, number>,
  allItems?: Record<string, MediaItem>
): boolean {
  if (favorites[item.id]) return true;
  if (!allItems) return false;
  const key = getMediaItemDeduplicationKey(item);
  for (const favId of Object.keys(favorites)) {
    const candidate = allItems[favId];
    if (candidate && getMediaItemDeduplicationKey(candidate) === key) {
      return true;
    }
  }
  return false;
}

export function selectFavoriteItems(
  items: Record<string, MediaItem>,
  favorites: Record<string, number>
): MediaItem[] {
  const deduped = deduplicateMediaItems(Object.values(items));
  const keyToPreferred = new Map<string, MediaItem>();
  for (const item of deduped) {
    keyToPreferred.set(getMediaItemDeduplicationKey(item), item);
  }

  const result: MediaItem[] = [];
  const seenIds = new Set<string>();
  const favTimestamps = new Map<string, number>();

  for (const [id, time] of Object.entries(favorites)) {
    const raw = items[id];
    if (!raw) continue;
    const preferred = keyToPreferred.get(getMediaItemDeduplicationKey(raw)) ?? raw;
    favTimestamps.set(
      preferred.id,
      Math.max(favTimestamps.get(preferred.id) ?? 0, time)
    );
    if (!seenIds.has(preferred.id)) {
      seenIds.add(preferred.id);
      result.push(preferred);
    }
  }

  return result.sort((a, b) => (favTimestamps.get(b.id) ?? 0) - (favTimestamps.get(a.id) ?? 0));
}

export function selectPlaylistItems(
  playlist: Playlist | undefined,
  items: Record<string, MediaItem>
): MediaItem[] {
  if (!playlist) return [];
  const deduped = deduplicateMediaItems(Object.values(items));
  const keyToPreferred = new Map<string, MediaItem>();
  for (const item of deduped) {
    keyToPreferred.set(getMediaItemDeduplicationKey(item), item);
  }

  return playlist.itemIds
    .map((id) => {
      const raw = items[id];
      if (!raw) return undefined;
      return keyToPreferred.get(getMediaItemDeduplicationKey(raw)) ?? raw;
    })
    .filter((item): item is MediaItem => Boolean(item));
}

