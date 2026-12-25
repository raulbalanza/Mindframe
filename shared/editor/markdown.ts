import { marked, type Token, type Tokens } from "marked";
import { safeUrl } from "../urls.ts";
import type { JsonMark, JsonNode } from "./json.ts";

export interface MarkdownContext {
  /** Where a page can be found, relative to the exported file. */
  pageLink?: (pageId: string) => { title: string; href: string } | null;
  fileHref?: (fileId: string) => string;
}

const escapeText = (text: string) =>
  text.replace(/([\\`*_[\]<>~$])/g, "\\$1").replace(/^(\s*)([#+-]|\d+\.)(\s)/gm, "$1\\$2$3");

function inline(nodes: JsonNode[] | undefined, ctx: MarkdownContext): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type === "inlineMath") return `$${node.attrs?.latex ?? ""}$`;
      if (node.type === "mention") {
        const { kind, target, label } = node.attrs ?? {};
        if (kind === "page") {
          const page = ctx.pageLink?.(String(target));
          return page ? `[${escapeText(page.title)}](${page.href})` : escapeText(String(label ?? ""));
        }
        return `${kind === "user" ? "@" : ""}${escapeText(String(label ?? ""))}`;
      }
      if (node.type !== "text") return inline(node.content, ctx);
      const marks = node.marks ?? [];
      const has = (type: string) => marks.some((mark) => mark.type === type);
      const raw = node.text ?? "";
      if (has("code")) {
        const fence = raw.includes("`") ? "``" : "`";
        return `${fence}${raw}${fence}`;
      }
      // Markers must touch the words they wrap, so keep outer spaces outside.
      const [, lead = "", body = "", tail = ""] = raw.match(/^(\s*)([\s\S]*?)(\s*)$/) ?? [];
      if (!body) return raw;
      let text = escapeText(body);
      if (has("bold")) text = `**${text}**`;
      if (has("italic")) text = `*${text}*`;
      if (has("strike")) text = `~~${text}~~`;
      if (has("underline")) text = `<u>${text}</u>`;
      const link = marks.find((mark) => mark.type === "link");
      if (link) text = `[${text}](${String(link.attrs?.href ?? "").replace(/[()\s]/g, encodeURIComponent)})`;
      return lead + text + tail;
    })
    .join("");
}

const indent = (text: string, prefix: string) =>
  text
    .split("\n")
    .map((line) => (line ? prefix + line : prefix.trimEnd()))
    .join("\n");

function list(items: JsonNode[], marker: (item: JsonNode, index: number) => string, ctx: MarkdownContext): string {
  return items
    .map((item, index) => {
      const bullet = marker(item, index);
      const width = " ".repeat(bullet.startsWith("- [") ? 2 : bullet.length);
      const body = blocks(item.content, ctx, "\n");
      const [first = "", ...rest] = body.split("\n");
      return [bullet + first, ...rest.map((line) => (line ? width + line : ""))].join("\n");
    })
    .join("\n");
}

function table(node: JsonNode, ctx: MarkdownContext): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) => blocks(cell.content, ctx, "\n").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, "<br>")),
  );
  const [head = [], ...body] = rows;
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...body.map(line)].join("\n");
}

function block(node: JsonNode, ctx: MarkdownContext): string {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case "paragraph":
      return inline(node.content, ctx);
    case "heading":
      return `${"#".repeat(Number(attrs.level ?? 1))} ${inline(node.content, ctx)}`;
    case "bulletList":
      return list(node.content ?? [], () => "- ", ctx);
    case "orderedList":
      return list(node.content ?? [], (_, index) => `${Number(attrs.start ?? 1) + index}. `, ctx);
    case "taskList":
      return list(node.content ?? [], (item) => `- [${item.attrs?.checked ? "x" : " "}] `, ctx);
    case "blockquote":
      return indent(blocks(node.content, ctx), "> ");
    case "callout":
      return indent(`${attrs.emoji ?? ""} ${blocks(node.content, ctx)}`.trim(), "> ");
    case "codeBlock": {
      const text = (node.content ?? []).map((child) => child.text ?? "").join("");
      const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
      const fence = "`".repeat(longest + 1);
      return `${fence}${attrs.language ?? ""}\n${text}\n${fence}`;
    }
    case "horizontalRule":
      return "---";
    case "details": {
      const [summary, content] = node.content ?? [];
      return `<details>\n<summary>${inline(summary?.content, ctx)}</summary>\n\n${blocks(content?.content, ctx)}\n\n</details>`;
    }
    case "table":
      return table(node, ctx);
    case "blockMath":
      return `$$\n${attrs.latex ?? ""}\n$$`;
    case "columns":
      return (node.content ?? []).map((column) => blocks(column.content, ctx)).join("\n\n");
    case "drawing":
    case "imageBlock": {
      const src = attrs.fileid ? (ctx.fileHref?.(String(attrs.fileid)) ?? `/files/${attrs.fileid}`) : (safeUrl(attrs.url) ?? "");
      return src ? `![${escapeText(String(attrs.caption ?? ""))}](${src})` : "";
    }
    case "fileBlock":
      return `[${escapeText(String(attrs.name ?? "File"))}](${ctx.fileHref?.(String(attrs.fileid)) ?? `/files/${attrs.fileid}`})`;
    case "embed":
      return safeUrl(attrs.url) ? `<${safeUrl(attrs.url)}>` : "";
    case "subpage":
    case "databaseBlock": {
      const page = ctx.pageLink?.(String(attrs.pageid));
      return page ? `[${escapeText(page.title)}](${page.href})` : "";
    }
    case "tableOfContents":
      return "";
    default:
      return node.content ? blocks(node.content, ctx) : "";
  }
}

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

function blocks(nodes: JsonNode[] | undefined, ctx: MarkdownContext, gap = "\n\n"): string {
  let output = "";
  let previous: JsonNode | undefined;
  for (const node of nodes ?? []) {
    const text = block(node, ctx);
    if (!text && node.type !== "paragraph") continue;
    // A list directly after its item's text stays attached; paragraphs always need a blank line.
    if (previous) output += LISTS.has(node.type) && !LISTS.has(previous.type) ? gap : "\n\n";
    output += text;
    previous = node;
  }
  return output;
}

export function toMarkdown(doc: JsonNode, ctx: MarkdownContext = {}): string {
  return `${blocks(doc.content, ctx).replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

// ---------------------------------------------------------------------------

const decodeEntities = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

function textNode(text: string, marks: JsonMark[]): JsonNode[] {
  if (!text) return [];
  // Code spans cannot carry other formatting in the schema.
  const code = marks.find((mark) => mark.type === "code");
  const applied = code ? [code] : marks;
  return [applied.length ? { type: "text", text, marks: applied } : { type: "text", text }];
}

function parseInline(tokens: Token[] | undefined, marks: JsonMark[] = []): JsonNode[] {
  const result: JsonNode[] = [];
  let underline = false;
  for (const token of tokens ?? []) {
    const active = underline ? [...marks, { type: "underline" }] : marks;
    switch (token.type) {
      case "strong":
        result.push(...parseInline(token.tokens, [...active, { type: "bold" }]));
        break;
      case "em":
        result.push(...parseInline(token.tokens, [...active, { type: "italic" }]));
        break;
      case "del":
        result.push(...parseInline(token.tokens, [...active, { type: "strike" }]));
        break;
      case "codespan":
        result.push(...textNode(decodeEntities(token.text), [{ type: "code" }]));
        break;
      case "br":
        result.push({ type: "hardBreak" });
        break;
      case "link": {
        const href = safeUrl(token.href);
        result.push(...parseInline(token.tokens, href ? [...active, { type: "link", attrs: { href } }] : active));
        break;
      }
      case "image":
        result.push(...textNode(token.text || token.href, active));
        break;
      case "html":
        if (/^<u>$/i.test(token.text)) underline = true;
        else if (/^<\/u>$/i.test(token.text)) underline = false;
        else if (/^<br\s*\/?>$/i.test(token.text)) result.push({ type: "hardBreak" });
        break;
      case "escape":
        result.push(...textNode(decodeEntities(token.text), active));
        break;
      default:
        if ("tokens" in token && token.tokens) result.push(...parseInline(token.tokens, active));
        else if ("text" in token) {
          const parts = decodeEntities(String(token.text)).split(/(?<![\\$\w])\$([^\s$](?:[^$\n]*[^\s$])?)\$(?![\w$])/);
          parts.forEach((part, index) => {
            if (index % 2) result.push({ type: "inlineMath", attrs: { latex: part } });
            else result.push(...textNode(part.replace(/\n/g, " "), active));
          });
        }
    }
  }
  return result;
}

const paragraph = (content: JsonNode[]): JsonNode => (content.length ? { type: "paragraph", content } : { type: "paragraph" });

function parseListItem(item: Tokens.ListItem): JsonNode[] {
  const content = parseBlocks(item.tokens.filter((token) => token.type !== "checkbox"));
  return content[0]?.type === "paragraph" ? content : [{ type: "paragraph" }, ...content];
}

function parseBlocks(tokens: Token[]): JsonNode[] {
  const result: JsonNode[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "heading":
        result.push({
          type: "heading",
          attrs: { level: Math.min(3, token.depth) },
          content: parseInline(token.tokens),
        });
        break;
      case "paragraph":
      case "text": {
        const inlineTokens: Token[] = ("tokens" in token && token.tokens) || [{ type: "text", raw: token.raw, text: token.text } as Token];
        const math = String(token.text).match(/^\$\$\s*([\s\S]+?)\s*\$\$$/);
        if (math) {
          result.push({ type: "blockMath", attrs: { latex: math[1] } });
          break;
        }
        // An image on a line of its own becomes an image block.
        let run: Token[] = [];
        const flush = () => {
          const content = parseInline(run);
          if (content.some((node) => node.type !== "text" || node.text?.trim())) result.push(paragraph(content));
          run = [];
        };
        for (const child of inlineTokens) {
          const url = child.type === "image" ? safeUrl(child.href) : null;
          if (url) {
            flush();
            result.push({ type: "imageBlock", attrs: { url, caption: (child as Tokens.Image).text } });
          } else run.push(child);
        }
        flush();
        break;
      }
      case "code":
        result.push({
          type: "codeBlock",
          attrs: { language: token.lang?.split(/\s/)[0] || null },
          content: token.text ? [{ type: "text", text: token.text }] : [],
        });
        break;
      case "blockquote":
        result.push({ type: "blockquote", content: nonEmpty(parseBlocks(token.tokens ?? [])) });
        break;
      case "hr":
        result.push({ type: "horizontalRule" });
        break;
      case "list": {
        const items = (token as Tokens.List).items;
        if (items.some((item) => item.task)) {
          result.push({
            type: "taskList",
            content: items.map((item) => ({
              type: "taskItem",
              attrs: { checked: Boolean(item.checked) },
              content: parseListItem(item),
            })),
          });
        } else {
          result.push({
            type: token.ordered ? "orderedList" : "bulletList",
            ...(token.ordered ? { attrs: { start: Number(token.start) || 1 } } : {}),
            content: items.map((item) => ({ type: "listItem", content: parseListItem(item) })),
          });
        }
        break;
      }
      case "table": {
        const { header, rows } = token as Tokens.Table;
        const cell = (type: string) => (entry: Tokens.TableCell) => ({ type, content: [paragraph(parseInline(entry.tokens))] });
        result.push({
          type: "table",
          content: [
            { type: "tableRow", content: header.map(cell("tableHeader")) },
            ...rows.map((row) => ({ type: "tableRow", content: row.map(cell("tableCell")) })),
          ],
        });
        break;
      }
      case "html": {
        const summary = String(token.raw).match(/<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*)/i);
        if (summary) {
          const inner: Token[] = [];
          let rest = summary[2] ?? "";
          let closed = /<\/details>/i.test(rest);
          rest = rest.replace(/<\/details>[\s\S]*/i, "");
          if (rest.trim()) inner.push(...marked.lexer(rest));
          while (!closed && index + 1 < tokens.length) {
            const next = tokens[++index]!;
            if (next.type === "html" && /<\/details>/i.test(next.raw)) closed = true;
            else inner.push(next);
          }
          result.push({
            type: "details",
            content: [
              { type: "detailsSummary", content: parseInline(marked.Lexer.lexInline(summary[1] ?? "")) },
              { type: "detailsContent", content: nonEmpty(parseBlocks(inner)) },
            ],
          });
          break;
        }
        const text = decodeEntities(String(token.raw).replace(/<[^>]*>/g, "")).trim();
        if (text) result.push(paragraph(textNode(text, [])));
        break;
      }
      default:
        if ("tokens" in token && token.tokens) result.push(...parseBlocks(token.tokens));
    }
  }
  return result;
}

const nonEmpty = (nodes: JsonNode[]) => (nodes.length ? nodes : [{ type: "paragraph" }]);

export function fromMarkdown(source: string): JsonNode {
  return { type: "doc", content: nonEmpty(parseBlocks(marked.lexer(source.replace(/\r\n?/g, "\n"), { gfm: true }))) };
}
