import { useState, useEffect } from "react";
import { Outlet } from "react-router-dom";
import { AnimatePresence } from "framer-motion";
import { Sidebar } from "./Sidebar";
import { UniversalSearchBar } from "./UniversalSearchBar";
import { AudioMiniPlayer } from "../audioplayer/AudioMiniPlayer";
import type { MediaItem } from "../../store/appStore";

type AudioState = {
  playlist: MediaItem[];
  playlistIndex: number;
  playToken: number;
} | null;

export function AppShell() {
  const [audioState, setAudioState] = useState<AudioState>(null);

  // Listen for audio play events dispatched by MusicLibraryPage / MediaDetailPage
  useEffect(() => {
    const handler = (e: Event) => {
      const { playlist, playlistIndex } = (e as CustomEvent).detail;
      setAudioState({ playlist, playlistIndex, playToken: Date.now() });
    };
    window.addEventListener("rcloneflix:play-audio", handler);
    return () => window.removeEventListener("rcloneflix:play-audio", handler);
  }, []);

  return (
    <div className="flex h-screen w-screen bg-void overflow-hidden">
      <Sidebar />
      <main className="flex-1 flex flex-col overflow-hidden relative">
        <header className="flex items-center justify-center px-4 py-2 border-b border-surface-border/30 bg-surface-base/40 backdrop-blur-md shrink-0 z-30">
          <UniversalSearchBar />
        </header>
        <div
          className="flex-1 overflow-y-auto"
          style={{ paddingBottom: audioState ? "72px" : "0" }}
        >
          <Outlet />
        </div>
        <AnimatePresence>
          {audioState && (
            <AudioMiniPlayer
              key={audioState.playToken}
              playlist={audioState.playlist}
              playlistIndex={audioState.playlistIndex}
              playToken={audioState.playToken}
              onClose={() => setAudioState(null)}
            />
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
