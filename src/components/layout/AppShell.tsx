import { Outlet } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { UniversalSearchBar } from "./UniversalSearchBar";
import { useAppStore } from "../../store/appStore";

export function AppShell() {
  const { audioState } = useAppStore();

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
      </main>
    </div>
  );
}
