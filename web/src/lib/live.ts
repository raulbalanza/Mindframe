import { useEffect } from "react";
import type { LiveEvent } from "../../../server/events.ts";
import { api, queryClient, refreshDatabase } from "./api.ts";

function apply(event: LiveEvent): void {
  const refresh = (queryKey: readonly unknown[]) => void queryClient.invalidateQueries({ queryKey });
  switch (event.type) {
    case "tree":
      refresh(api.pages.tree.queryKey());
      refresh(api.pages.favorites.queryKey());
      refresh(api.pages.trashed.queryKey());
      refresh(api.pages.archived.queryKey());
      refresh(api.pages.titles.queryKey());
      refresh(api.pages.below.queryKey());
      break;
    case "page":
      refresh(api.pages.get.queryKey({ id: event.id }));
      refresh(api.sharing.get.queryKey({ id: event.id }));
      refresh(api.pages.revisions.queryKey({ id: event.id }));
      break;
    case "database":
      refreshDatabase(event.id);
      // The row page shows the same values.
      refresh(api.pages.get.queryKey());
      break;
    case "comments":
      refresh(api.comments.list.queryKey({ pageId: event.id }));
      break;
    case "notifications":
      refresh(api.notifications.list.queryKey());
      refresh(api.notifications.unread.queryKey());
      break;
    case "members":
      refresh(api.members.list.queryKey());
      refresh(api.auth.status.queryKey());
      break;
    case "sections":
      refresh(api.sections.list.queryKey());
      refresh(api.mcp.settings.queryKey());
      refresh(api.mcp.keys.queryKey());
      refresh(api.pages.tree.queryKey());
      break;
    case "workspace":
      refresh(api.auth.status.queryKey());
      refresh(api.pages.archived.queryKey());
      break;
  }
}

/** Keep everything on screen current while the app is open. */
export function useLiveUpdates(): void {
  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let attempts = 0;
    let stopped = false;
    const pending = new Map<string, LiveEvent>();
    let flush: number | undefined;

    const open = () => {
      socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/live/events`);
      socket.onopen = () => {
        // Whatever happened while we were away was missed.
        if (attempts > 0) void queryClient.invalidateQueries();
        attempts = 0;
      };
      socket.onmessage = (message) => {
        pending.set(message.data as string, JSON.parse(message.data as string) as LiveEvent);
        flush ??= window.setTimeout(() => {
          flush = undefined;
          const events = [...pending.values()];
          pending.clear();
          events.forEach(apply);
        }, 60);
      };
      socket.onclose = ({ code }) => {
        if (stopped) return;
        attempts += 1;
        if (code === 4401) void queryClient.invalidateQueries({ queryKey: api.auth.status.queryKey() });
        timer = window.setTimeout(open, Math.min(30_000, 500 * 2 ** attempts) * (0.7 + Math.random() * 0.6));
      };
    };
    open();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(flush);
      socket?.close();
    };
  }, []);
}
