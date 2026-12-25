import type { Editor, Range } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { LucideIcon } from "lucide-react";
import {
  CalendarDays, ChevronRight, Code2, Columns2, Columns3, Database, FileUp, FileText, Frame, Heading1, Heading2, Heading3,
  Image, Info, List, ListChecks, ListOrdered, ListTree, Minus, Quote, Shapes, Sigma, Table, Type, AtSign,
} from "lucide-react";
import { dayKey } from "../../../shared/database.ts";
import { addFiles } from "./files.ts";

export interface EditorActions {
  pageId: string;
  createPage: (kind: "page" | "database") => Promise<string | null>;
  openPage: (id: string) => void;
  draw: (block: string) => void;
}

export interface BlockKind {
  id: string;
  label: string;
  icon: LucideIcon;
  words: string;
  isActive: (editor: Editor) => boolean;
  apply: (editor: Editor) => void;
}

const reset = (editor: Editor) => editor.chain().focus().clearNodes();

/** Blocks made of text, which can be turned into one another. */
export const BLOCK_KINDS: BlockKind[] = [
  { id: "text", label: "Text", icon: Type, words: "paragraph plain", isActive: (e) => e.isActive("paragraph") && !["bulletList", "orderedList", "taskList", "blockquote", "callout", "details"].some((name) => e.isActive(name)), apply: (e) => reset(e).run() },
  { id: "h1", label: "Heading 1", icon: Heading1, words: "title large h1", isActive: (e) => e.isActive("heading", { level: 1 }), apply: (e) => reset(e).setHeading({ level: 1 }).run() },
  { id: "h2", label: "Heading 2", icon: Heading2, words: "subtitle medium h2", isActive: (e) => e.isActive("heading", { level: 2 }), apply: (e) => reset(e).setHeading({ level: 2 }).run() },
  { id: "h3", label: "Heading 3", icon: Heading3, words: "small h3", isActive: (e) => e.isActive("heading", { level: 3 }), apply: (e) => reset(e).setHeading({ level: 3 }).run() },
  { id: "todo", label: "To-do list", icon: ListChecks, words: "task checkbox check", isActive: (e) => e.isActive("taskList"), apply: (e) => reset(e).toggleTaskList().run() },
  { id: "bullets", label: "Bulleted list", icon: List, words: "unordered ul point", isActive: (e) => e.isActive("bulletList"), apply: (e) => reset(e).toggleBulletList().run() },
  { id: "numbers", label: "Numbered list", icon: ListOrdered, words: "ordered ol", isActive: (e) => e.isActive("orderedList"), apply: (e) => reset(e).toggleOrderedList().run() },
  { id: "toggle", label: "Toggle", icon: ChevronRight, words: "collapse details fold hide", isActive: (e) => e.isActive("details"), apply: (e) => reset(e).setDetails().run() },
  { id: "quote", label: "Quote", icon: Quote, words: "blockquote citation", isActive: (e) => e.isActive("blockquote"), apply: (e) => reset(e).setBlockquote().run() },
  { id: "callout", label: "Callout", icon: Info, words: "note tip warning highlight box", isActive: (e) => e.isActive("callout"), apply: (e) => reset(e).wrapIn("callout").run() },
  { id: "code", label: "Code", icon: Code2, words: "snippet pre program", isActive: (e) => e.isActive("codeBlock"), apply: (e) => reset(e).setCodeBlock().run() },
];

export interface SlashItem {
  id: string;
  label: string;
  icon: LucideIcon;
  words: string;
  hint?: string;
  run: (editor: Editor, range: Range, actions: EditorActions) => void;
}

const HINTS: Record<string, string> = { h1: "#", h2: "##", h3: "###", todo: "[]", bullets: "-", numbers: "1.", quote: ">", code: "```", divider: "---" };

/** Put a block where the slash was typed, replacing the line when it is empty. Returns where it starts. */
export function insertBlock(editor: Editor, range: Range, content: object): number {
  editor.chain().focus().deleteRange(range).run();
  const { $from } = editor.state.selection;
  const empty = $from.parent.isTextblock && $from.parent.content.size === 0 && $from.parent.type.name === "paragraph";
  const at = empty ? { from: $from.before(), to: $from.after() } : $from.after();
  editor.chain().insertContentAt(at, content).run();
  return typeof at === "number" ? at : at.from;
}

export function pickFile(accept: string, onFiles: (files: File[]) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = true;
  input.onchange = () => onFiles([...(input.files ?? [])]);
  input.click();
}

const child = (type: "subpage" | "databaseBlock", kind: "page" | "database"): SlashItem["run"] => async (editor, range, actions) => {
  editor.chain().focus().deleteRange(range).run();
  const id = await actions.createPage(kind);
  if (!id || editor.isDestroyed) return;
  const { from, to } = editor.state.selection;
  insertBlock(editor, { from, to }, { type, attrs: { pageid: id } });
  if (kind === "page") actions.openPage(id);
};

const paragraph = { type: "paragraph" };
const columns = (count: number): SlashItem["run"] => (editor, range) => {
  const at = insertBlock(editor, range, { type: "columns", content: Array.from({ length: count }, () => ({ type: "column", content: [paragraph] })) });
  // Start writing in the first column: past the openings of the columns, the column and its paragraph.
  editor.commands.setTextSelection(at + 3);
};

export const SLASH_ITEMS: SlashItem[] = [
  ...BLOCK_KINDS.map(
    (kind): SlashItem => ({
      ...kind,
      hint: HINTS[kind.id],
      run: (editor, range) => {
        editor.chain().focus().deleteRange(range).run();
        kind.apply(editor);
      },
    }),
  ),
  { id: "page", label: "Page", icon: FileText, words: "subpage new child", run: child("subpage", "page") },
  { id: "database", label: "Database", icon: Database, words: "table board calendar kanban list gallery tracker", run: child("databaseBlock", "database") },
  { id: "table", label: "Simple table", icon: Table, words: "grid rows columns", run: (e, range) => void e.chain().focus().deleteRange(range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: "divider", label: "Divider", icon: Minus, words: "line rule separator hr", hint: HINTS.divider, run: (e, range) => void e.chain().focus().deleteRange(range).setHorizontalRule().run() },
  { id: "image", label: "Image", icon: Image, words: "picture photo upload", run: (e, range) => insertBlock(e, range, { type: "imageBlock" }) },
  { id: "drawing", label: "Drawing", icon: Shapes, words: "excalidraw sketch diagram whiteboard draw", run: (e, range, { draw }) => {
    const id = crypto.randomUUID();
    const at = insertBlock(e, range, { type: "drawing", attrs: { id } });
    // Go on below it. If it stayed selected, the next letter typed would replace the drawing.
    e.commands.command(({ tr }) => !!tr.setSelection(Selection.near(tr.doc.resolve(at + 1))));
    draw(id);
  } },
  { id: "file", label: "File", icon: FileUp, words: "attachment upload pdf video", run: (e, range, { pageId }) => {
    e.chain().focus().deleteRange(range).run();
    pickFile("", (files) => void addFiles(e, pageId, files));
  } },
  { id: "embed", label: "Embed", icon: Frame, words: "youtube figma loom video map iframe", run: (e, range) => insertBlock(e, range, { type: "embed" }) },
  { id: "math", label: "Equation", icon: Sigma, words: "math latex katex formula", run: (e, range) => insertBlock(e, range, { type: "blockMath", attrs: { latex: "" } }) },
  { id: "columns2", label: "2 columns", icon: Columns2, words: "layout side", run: columns(2) },
  { id: "columns3", label: "3 columns", icon: Columns3, words: "layout side", run: columns(3) },
  { id: "toc", label: "Table of contents", icon: ListTree, words: "outline toc headings", run: (e, range) => insertBlock(e, range, { type: "tableOfContents" }) },
  { id: "mention", label: "Mention", icon: AtSign, words: "person link page", hint: "@", run: (e, range) => void e.chain().focus().deleteRange(range).insertContent("@").run() },
  { id: "today", label: "Today's date", icon: CalendarDays, words: "date now", run: (e, range) => {
    const today = dayKey(new Date());
    e.chain().focus().deleteRange(range).insertContent([{ type: "mention", attrs: { kind: "date", target: today, label: today } }, { type: "text", text: " " }]).run();
  } },
];

export function searchSlash(query: string): SlashItem[] {
  const wanted = query.toLowerCase().trim();
  if (!wanted) return SLASH_ITEMS;
  const score = (item: SlashItem) => {
    const label = item.label.toLowerCase();
    if (label.startsWith(wanted)) return 3;
    if (label.includes(wanted)) return 2;
    return item.words.split(" ").some((word) => word.startsWith(wanted)) || item.id.startsWith(wanted) ? 1 : 0;
  };
  return SLASH_ITEMS.map((item) => ({ item, score: score(item) })).filter((entry) => entry.score).sort((a, b) => b.score - a.score).map((entry) => entry.item);
}

/** The block at a position, for the handle's menu. */
export interface BlockTarget {
  node: Node;
  pos: number;
}

export const isTextBlock = (node: Node) =>
  ["paragraph", "heading", "bulletList", "orderedList", "taskList", "blockquote", "callout", "codeBlock", "details"].includes(node.type.name);

export function turnInto(editor: Editor, { node, pos }: BlockTarget, kind: BlockKind): void {
  // From the first to the last text inside the block, so that whole lists convert.
  let first: number | null = null;
  let last = pos + 1;
  if (node.isTextblock) first = pos + 1;
  node.descendants((inner, offset) => {
    if (!inner.isTextblock) return;
    first ??= pos + 1 + offset + 1;
    last = pos + 1 + offset + 1 + inner.content.size;
  });
  if (first === null) return;
  editor.chain().setTextSelection({ from: first, to: Math.max(first, node.isTextblock ? pos + 1 + node.content.size : last) }).run();
  kind.apply(editor);
  editor.commands.setTextSelection(editor.state.selection.to);
}

export function duplicateBlock(editor: Editor, { node, pos }: BlockTarget): void {
  const json = node.toJSON() as { attrs?: Record<string, unknown> };
  if (json.attrs?.id) json.attrs = { ...json.attrs, id: null };
  editor.commands.insertContentAt(pos + node.nodeSize, json);
}
