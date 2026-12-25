import { useSyncExternalStore } from "react";

/** A small value kept in this browser and shared between components. */
export function stored<T>(key: string, fallback: T) {
  const name = `mindframe:${key}`;
  let value = fallback;
  try {
    const saved = localStorage.getItem(name);
    if (saved !== null) value = JSON.parse(saved) as T;
  } catch {
    // Storage can be blocked; the setting then lasts until the page is closed.
  }
  const listeners = new Set<() => void>();
  const set = (next: T | ((current: T) => T)) => {
    value = typeof next === "function" ? (next as (current: T) => T)(value) : next;
    try {
      localStorage.setItem(name, JSON.stringify(value));
    } catch {
      // See above.
    }
    listeners.forEach((listener) => listener());
  };
  const use = () =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => value,
    );
  return { get: () => value, set, use };
}

export type Theme = "system" | "light" | "dark";
export const theme = stored<Theme>("theme", "system");
export function applyTheme(): void {
  const value = theme.get();
  if (value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}

export const sidebarOpen = stored("sidebar", true);
export const expandedPages = stored<Record<string, boolean>>("expanded", {});
/** Pages folded in the archive. Unlike in the sidebar everything is open at first, so that nothing is overlooked. */
export const foldedInArchive = stored<Record<string, boolean>>("archive-folded", {});
/** The view last used in each database. */
export const lastViews = stored<Record<string, string>>("views", {});
