import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import type { Outputs } from "../lib/api.ts";
import { useLiveUpdates } from "../lib/live.ts";
import { sidebarOpen } from "../lib/store.ts";
import { SettingsScreen } from "../settings/settings.tsx";
import { CrashScreen } from "../ui/crash.tsx";
import { ArchiveScreen, PlaceholderScreen } from "./archive.tsx";
import { Home, TemplatesScreen, TrashScreen } from "./home.tsx";
import { SearchDialog } from "./search.tsx";
import { Sidebar } from "./sidebar.tsx";

// Brings the editor along, which is most of the code.
const PageScreen = lazy(() => import("../page/page.tsx").then((module) => ({ default: module.PageScreen })));

export function Shell({ status }: { status: Outputs["auth"]["status"] }) {
  useLiveUpdates();
  const open = sidebarOpen.use();
  const [searching, setSearching] = useState(false);
  const location = useLocation();

  useEffect(() => {
    // On a phone the sidebar covers the page, so it steps aside after a choice.
    if (window.innerWidth <= 760) sidebarOpen.set(false);
  }, [location.pathname]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key === "k" && !event.shiftKey) setSearching(true);
      else if (event.key === "\\") sidebarOpen.set((current) => !current);
      else return;
      event.preventDefault();
    };
    // Everything saves by itself, so the browser should not offer to save the page as a file.
    // Listens first, because drawings keep their keys to themselves.
    const onSave = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onSave, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onSave, true);
    };
  }, []);

  return (
    <div className={`shell ${open ? "" : "closed"}`}>
      <Sidebar status={status} onSearch={() => setSearching(true)} />
      <div className="scrim" onClick={() => sidebarOpen.set(false)} />
      <div className="sheet">
        <CrashScreen key={location.pathname}>
        <Suspense fallback={<main className="center"><div className="spinner" /></main>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/p/:id" element={<PageScreen />} />
          <Route path="/archive" element={<ArchiveScreen />} />
          <Route path="/archive/:id" element={<PlaceholderScreen />} />
          <Route path="/trash" element={<TrashScreen />} />
          <Route path="/templates" element={<TemplatesScreen />} />
          <Route path="/settings/:tab?" element={<SettingsScreen status={status} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
        </CrashScreen>
      </div>
      {searching && <SearchDialog onClose={() => setSearching(false)} />}
    </div>
  );
}
