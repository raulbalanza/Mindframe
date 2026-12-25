import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { modifier } from "../lib/format.ts";
import { IconButton } from "../ui/kit.tsx";

/*
 * Searches what is on the screen instead of the document behind it. That way it is the same for pages
 * being written, public ones and databases. The browser paints the matches by itself (CSS highlights),
 * because the editor would take marks in its text for changes.
 */

/** Text that belongs to the tools around the page, or that is there twice. */
const NOT_TEXT = "button:not(.th-label, .name), select, svg, style, script, .sr-only, .database-bar, .open, .placeholder, .page-tools, .toolbar, .table-tools, .block-handle, .block-contents, .katex, .caret";
const FIELDS = "textarea, input.caption, input.name-input";
const INLINE = /^(A|ABBR|B|CODE|DEL|EM|I|MARK|S|SMALL|SPAN|STRONG|SUB|SUP|U)$/;
const FOLDED = '[data-type="detailsContent"][hidden]';

interface Match {
  range: StaticRange;
  /** Nothing inside a field can be painted, so it is marked as a whole. */
  field?: HTMLElement;
}

/** The text without case and accents, and where each of its letters was. */
function fold(source: string): { text: string; at: number[] } {
  let text = "";
  const at: number[] = [];
  let index = 0;
  for (const char of source) {
    const plain = char === "\u00a0" ? " " : (char < "\u0080" ? char : char.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase();
    text += plain;
    for (let unit = 0; unit < plain.length; unit++) at.push(index);
    index += char.length;
  }
  return { text, at: [...at, index] };
}

function search(article: HTMLElement, query: string): Match[] {
  const wanted = fold(query).text;
  const matches: Match[] = [];
  if (!wanted) return matches;
  const isShown = (element: Element): boolean => {
    const folded = element.closest(FOLDED);
    return folded ? isShown(folded.parentElement!) : element.checkVisibility();
  };

  // One line of text can be in many nodes, when parts of it are bold or links.
  let line: Text[] = [];
  let block: Element | null = null;
  const flush = () => {
    if (!line.length) return;
    const source = line.map((node) => node.data).join("");
    const { text, at } = fold(source);
    let found = text.indexOf(wanted);
    if (found >= 0 && isShown(line[0]!.parentElement!)) {
      let index = 0;
      let before = 0;
      const place = (offset: number, isEnd: boolean): [Text, number] => {
        while (index < line.length - 1 && (isEnd ? offset > before + line[index]!.length : offset >= before + line[index]!.length)) before += line[index++]!.length;
        return [line[index]!, offset - before];
      };
      for (; found >= 0; found = text.indexOf(wanted, found + wanted.length)) {
        const [startContainer, startOffset] = place(at[found]!, false);
        const [endContainer, endOffset] = place(at[found + wanted.length]!, true);
        matches.push({ range: new StaticRange({ startContainer, startOffset, endContainer, endOffset }) });
      }
    }
    line = [];
  };

  const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Element && node.matches(NOT_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Text) {
      if (node.parentElement!.matches("textarea")) continue;
      let above = node.parentElement!;
      while (INLINE.test(above.tagName) && above !== article) above = above.parentElement!;
      if (above !== block) flush();
      block = above;
      line.push(node);
    } else if (node instanceof HTMLBRElement) flush();
    else if (node instanceof HTMLElement && node.matches(FIELDS)) {
      flush();
      if (fold((node as HTMLInputElement).value).text.includes(wanted) && isShown(node)) {
        const parent = node.parentNode!;
        const position = [...parent.childNodes].indexOf(node);
        matches.push({ field: node, range: new StaticRange({ startContainer: parent, startOffset: position, endContainer: parent, endOffset: position + 1 }) });
      }
    }
  }
  flush();
  return matches;
}

function liveRange({ range }: Match): Range {
  const live = document.createRange();
  live.setStart(range.startContainer, range.startOffset);
  live.setEnd(range.endContainer, range.endOffset);
  return live;
}

/** The first match from here on, or the first one of all. */
function indexFrom(matches: Match[], from: Range): number {
  try {
    return Math.max(0, matches.findIndex(({ range }) => from.comparePoint(range.startContainer, range.startOffset) >= 0));
  } catch {
    // That part of the page is gone.
    return 0;
  }
}

function paint(matches: Match[], current: Match | undefined): void {
  document.querySelectorAll("[data-found]").forEach((field) => field.removeAttribute("data-found"));
  for (const { field } of matches) field?.setAttribute("data-found", field === current?.field ? "now" : "");
  // Firefox has these since version 140. Without them, one can still go from match to match.
  if (!globalThis.CSS?.highlights) return;
  CSS.highlights.set("found", new Highlight(...matches.filter((match) => match !== current && !match.field).map(({ range }) => range)));
  CSS.highlights.set("found-now", new Highlight(...(current && !current.field ? [current.range] : [])));
}

function reveal(match: Match, scroll: HTMLElement): void {
  const element = match.field ?? match.range.startContainer.parentElement!;
  for (let folded = element.closest(FOLDED); folded; folded = folded.parentElement!.closest(FOLDED)) {
    // What the button of the toggle does, but that one also moves the cursor into the text.
    folded.closest('[data-type="details"]')?.classList.add("is-open");
    folded.dispatchEvent(new Event("toggleDetailsContent"));
  }
  // Sideways too, for wide tables.
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  const place = match.field?.getBoundingClientRect() ?? liveRange(match).getBoundingClientRect();
  const view = scroll.getBoundingClientRect();
  if (place.top < view.top + 60 || place.bottom > view.bottom - 40) scroll.scrollTop += place.top - (view.top + view.height / 2);
}

/** Pages on the screen that can be searched. There can be two, when a row is open next to its database. */
const regions: Element[] = [];
/** Closes the search that is open. There is one at a time, because the matches are painted for the whole window. */
let hideOpen: (() => void) | undefined;

/** Goes at the start of the part that scrolls, next to the article. */
export function FindInPage({ ref }: { ref?: Ref<() => void> }) {
  const place = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState({ index: 0, total: 0 });
  const now = useRef<{ from: Range | null; match?: Match; before: HTMLElement | null }>({ from: null, before: null });
  const latest = useRef({ open, query });
  latest.current = { open, query };

  const update = useCallback((step: number | null) => {
    const scroll = place.current!.parentElement!;
    const article = scroll.querySelector("article")!;
    const matches = search(article, latest.current.query);
    let index = 0;
    if (now.current.from) index = indexFrom(matches, now.current.from);
    else {
      const { top } = scroll.getBoundingClientRect();
      index = Math.max(0, matches.findIndex((match) => (match.field ?? liveRange(match)).getBoundingClientRect().bottom > top));
    }
    if (step && matches.length) index = (index + step + matches.length) % matches.length;
    const match = matches[index];
    now.current.match = match;
    if (match && step !== null) {
      now.current.from = liveRange(match);
      reveal(match, scroll);
    }
    paint(matches, match);
    setResult({ index, total: matches.length });
  }, []);

  const hide = useCallback(() => setOpen(false), []);
  const start = useCallback(() => {
    if (hideOpen !== hide) hideOpen?.();
    hideOpen = hide;
    const selection = getSelection();
    const selected = selection?.toString().trim() ?? "";
    const scroll = place.current!.parentElement!;
    if (!latest.current.open) now.current = { from: null, before: document.activeElement as HTMLElement | null };
    if (selected && selected.length <= 100 && !selected.includes("\n") && scroll.querySelector("article")!.contains(selection!.anchorNode)) {
      now.current.from = selection!.getRangeAt(0).cloneRange();
      setQuery(selected);
    }
    setOpen(true);
    input.current?.focus();
    input.current?.select();
  }, [hide]);
  useImperativeHandle(ref, () => start, [start]);

  const close = () => {
    const { match, before } = now.current;
    hide();
    if (query && match?.field) return match.field.focus({ preventScroll: true });
    const text = match?.range.endContainer.parentElement;
    if (!query || !text?.isContentEditable) return before?.focus({ preventScroll: true });
    // Go on writing where it was found. Selecting it would let the next letter replace it.
    const editor = text.closest<TiptapEditorHTMLElement>(".ProseMirror")?.editor;
    editor?.commands.setTextSelection(editor.view.posAtDOM(match!.range.endContainer, match!.range.endOffset));
    // The command for this waits a moment, in which a letter could get lost.
    editor?.view.focus();
  };

  useEffect(() => {
    const region = place.current!.closest("main, .peek, .public")!;
    regions.push(region);
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || !(modifier === "⌘" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      if ((regions.find((entry) => entry.contains(document.activeElement)) ?? regions.at(-1)) !== region) return;
      // Dialogs and drawings cover the page. There, the search of the browser is of more use.
      if (document.querySelector(".overlay") || region.closest("[inert]")) return;
      const key = event.key.toLowerCase();
      if (key === "f" && !event.shiftKey) start();
      else if (key === "g" && latest.current.open) update(event.shiftKey ? -1 : 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      regions.splice(regions.indexOf(region), 1);
      window.removeEventListener("keydown", onKey);
    };
  }, [start, update]);

  useEffect(() => {
    if (open) input.current?.select();
  }, [open]);
  useEffect(() => {
    if (open) update(0);
  }, [open, query, update]);
  // The page can change meanwhile, by this person or by others.
  useEffect(() => {
    if (!open) return;
    const article = place.current!.parentElement!.querySelector("article")!;
    let timer: number | undefined;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => update(null), 150);
    };
    const observer = new MutationObserver(later);
    observer.observe(article, { childList: true, characterData: true, subtree: true });
    article.addEventListener("input", later);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      article.removeEventListener("input", later);
      paint([], undefined);
    };
  }, [open, update]);

  return (
    <div className="find-place" ref={place}>
      {open && (
        <div className="find" role="search" aria-label="Find in page">
          <input
            ref={input}
            className="input bare"
            autoFocus
            placeholder="Find in page"
            aria-label="Find in page"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") update(event.shiftKey ? -1 : 1);
              else if (event.key === "Escape") close();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <span className="count" role="status">{query && (result.total ? `${result.index + 1} of ${result.total}` : "Not found")}</span>
          <IconButton label="Previous match" keys="⇧ Enter" className="small" disabled={!result.total} onClick={() => update(-1)}><ChevronUp size={16} /></IconButton>
          <IconButton label="Next match" keys="Enter" className="small" disabled={!result.total} onClick={() => update(1)}><ChevronDown size={16} /></IconButton>
          <IconButton label="Close" keys="Esc" className="small" onClick={close}><X size={16} /></IconButton>
        </div>
      )}
    </div>
  );
}
