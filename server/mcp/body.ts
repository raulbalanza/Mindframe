import { walk, type JsonNode } from "../../shared/editor/json.ts";
import { fromMarkdown, toMarkdown, type MarkdownContext } from "../../shared/editor/markdown.ts";
import type { Piece } from "../docs.ts";

export interface BodyContext extends MarkdownContext {
  /** The page a link points to, if it is one that can be opened. */
  pageAt: (href: string) => { id: string; title: string } | null;
  /** The file of this page that an address points to. */
  fileAt: (href: string) => string | null;
}

const textOf = (node: JsonNode, ctx: BodyContext) => toMarkdown({ type: "doc", content: [node] }, ctx).trim();

/** What a text becomes, block by block, together with how each block reads in Markdown. */
const parse = (markdown: string, ctx: BodyContext) =>
  (fromMarkdown(markdown).content ?? []).map((node) => ({ node, text: textOf(node, ctx) })).filter((entry) => entry.text);

/** Turn links to pages into mentions, and pictures kept in this page back into what they were. */
function connect(node: JsonNode, files: Map<string, JsonNode>, ctx: BodyContext): JsonNode {
  if (node.type === "text") {
    const link = node.marks?.find((mark) => mark.type === "link");
    const page = link && ctx.pageAt(String(link.attrs?.href));
    return page ? { type: "mention", attrs: { kind: "page", target: page.id, label: page.title } } : node;
  }
  if (node.type === "imageBlock") {
    const fileid = ctx.fileAt(String(node.attrs?.url ?? ""));
    const { id: _, ...before } = files.get(fileid ?? "")?.attrs ?? {};
    if (fileid) return { type: files.get(fileid)?.type ?? "imageBlock", attrs: { ...before, fileid, caption: node.attrs?.caption ?? "" } };
  }
  return node.content ? { ...node, content: node.content.map((child) => connect(child, files, ctx)) } : node;
}

/** A block that was changed keeps what Markdown cannot say, such as its colors. */
function inherit(old: JsonNode, next: JsonNode): JsonNode {
  if (old.type === next.type) return { ...next, attrs: { ...old.attrs, ...next.attrs } };
  if (old.type !== "callout" || next.type !== "blockquote") return next;
  const emoji = String(old.attrs?.emoji ?? "");
  const [first, ...rest] = next.content ?? [];
  const [text, ...others] = first?.content ?? [];
  if (!first || !text?.text?.startsWith(emoji)) return next;
  const left = text.text.slice(emoji.length).trimStart();
  return { type: "callout", attrs: old.attrs, content: [{ ...first, content: [...(left ? [{ ...text, text: left }] : []), ...others] }, ...rest] };
}

/**
 * Turn a changed text back into blocks. A block that still reads the same is kept, with everything that Markdown leaves
 * out: comments, colors, sizes, columns. Blocks that Markdown does not show at all stay behind the one they followed.
 */
export function mergeMarkdown(old: JsonNode, markdown: string, ctx: BodyContext): Piece[] {
  const blocks = old.content ?? [];
  const files = new Map<string, JsonNode>();
  walk(old, (node) => void (node.attrs?.fileid && files.set(String(node.attrs.fileid), node)));
  // One old block can read like several, as columns do.
  const readings = blocks.map((node) => parse(textOf(node, ctx), ctx).map((entry) => entry.text));
  const starts = Map.groupBy([...blocks.keys()].filter((index) => readings[index]!.length), (index) => readings[index]![0]!);

  const next = parse(markdown, ctx);
  const used = new Set<number>();
  const result: (Piece & { from?: number })[] = [];
  let last = -1;
  for (let at = 0; at < next.length; ) {
    const fits = (starts.get(next[at]!.text) ?? []).filter((index) => !used.has(index) && readings[index]!.every((text, offset) => next[at + offset]?.text === text));
    const best = fits.sort((a, b) => readings[b]!.length - readings[a]!.length || Number(b > last) - Number(a > last) || a - b)[0];
    if (best === undefined) {
      result.push({ node: connect(next[at]!.node, files, ctx) });
      at += 1;
      continue;
    }
    used.add(best);
    last = Math.max(last, best);
    result.push({ node: blocks[best]!, kept: best, from: best });
    at += readings[best]!.length;
  }

  // Between two blocks that stayed, as many new blocks as old ones are most likely the same ones, changed.
  for (let start = 0; start < result.length; start++) {
    if (result[start]!.kept !== undefined) continue;
    let end = start;
    while (end < result.length && result[end]!.kept === undefined) end++;
    const from = start ? result[start - 1]!.kept! : -1;
    const to = result[end]?.kept ?? blocks.length;
    const gone = [...blocks.keys()].filter((index) => index > from && index < to && readings[index]!.length && !used.has(index));
    if (gone.length === end - start) {
      gone.forEach((index, offset) => {
        used.add(index);
        result[start + offset] = { node: inherit(blocks[index]!, result[start + offset]!.node), from: index };
      });
    }
    start = end;
  }

  let tail = blocks.length;
  while (tail > 0 && blocks[tail - 1]!.type === "paragraph" && !readings[tail - 1]!.length) tail--;
  blocks.forEach((node, index) => {
    if (readings[index]!.length) return;
    const piece = { node, kept: index, from: index };
    if (index >= tail) return void result.push(piece);
    let before = index - 1;
    while (before >= 0 && !result.some((entry) => entry.from === before)) before--;
    result.splice(before < 0 ? 0 : result.findIndex((entry) => entry.from === before) + 1, 0, piece);
  });
  return result;
}

/** Add text at the end, in front of trailing empty lines. */
export function appendMarkdown(old: JsonNode, markdown: string, ctx: BodyContext): Piece[] {
  const pieces: Piece[] = (old.content ?? []).map((node, index) => ({ node, kept: index }));
  let end = pieces.length;
  while (end > 0 && pieces[end - 1]!.node.type === "paragraph" && !pieces[end - 1]!.node.content?.length) end--;
  pieces.splice(end, 0, ...parse(markdown, ctx).map((entry) => ({ node: connect(entry.node, new Map(), ctx) })));
  return pieces;
}

/** The blocks of a new page. */
export const newBody = (markdown: string, ctx: BodyContext): JsonNode => ({ type: "doc", content: appendMarkdown({ type: "doc", content: [{ type: "paragraph" }] }, markdown, ctx).map((piece) => piece.node) });
