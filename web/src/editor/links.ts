import type { EditorView } from "@tiptap/pm/view";
import { normalizeUrl, safeUrl } from "../../../shared/urls.ts";

function linkAt(view: EditorView, event: MouseEvent): string | null {
  const anchor = (event.target as Element).closest("a");
  if (!anchor || !view.dom.contains(anchor)) return null;
  // Blocks such as files have links of their own, which work by themselves.
  const mark = view.state.doc.nodeAt(view.posAtDOM(anchor, 0))?.marks.find(({ type }) => type.name === "link");
  return mark ? safeUrl(mark.attrs.href) ?? normalizeUrl(String(mark.attrs.href)) : null;
}

const inNewTab = (event: MouseEvent) => event.metaKey || event.ctrlKey;

/** Opens the link that was clicked, because browsers do not follow links in text that can be edited. */
export function followLink(view: EditorView, event: MouseEvent, navigate: (path: string) => void): boolean {
  // Selecting a part of a link, to change it, also ends in a click.
  if (event.shiftKey || event.altKey || !window.getSelection()?.isCollapsed) return false;
  const href = linkAt(view, event);
  if (!href) return false;
  event.preventDefault();
  const url = new URL(href, location.href);
  if (url.origin === location.origin && url.pathname.startsWith("/p/") && !inNewTab(event)) navigate(url.pathname + url.search + url.hash);
  else if (/^https?:$/.test(url.protocol)) window.open(url, "_blank", "noopener,noreferrer");
  else location.href = url.href;
  return true;
}

/** With Ctrl or Cmd, a click selects the whole block, and the next letter typed would replace it. Not on links. */
export const keepsSelection = (view: EditorView, event: MouseEvent) => inNewTab(event) && linkAt(view, event) !== null;
