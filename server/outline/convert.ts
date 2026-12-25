import type { Color } from "../../shared/colors.ts";
import type { JsonMark, JsonNode } from "../../shared/editor/json.ts";
import { isShownImage } from "../../shared/files.ts";
import { safeUrl } from "../../shared/urls.ts";
import { emojiNamed } from "../imports/icons.ts";

/** What could not be brought over as it was. */
export type Lost = "file" | "link" | "person" | "emoji" | "image" | "block";

export interface ConvertContext {
  /** The new page for a document or collection, by its id or by the short id in its address. */
  page: (id: string) => { id: string; title: string } | undefined;
  /** The account here for a person there. */
  user: (id: string) => string | undefined;
  /** An attachment, as a file of the page that is being converted. */
  file: (id: string) => { id: string; name: string; mime: string; size: number } | undefined;
  lost: (what: Lost, name: string) => void;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ATTACHMENT = new RegExp(`/api/attachments\\.redirect\\?id=(${UUID})`, "i");
const PAGE = new RegExp(`/(?:doc|collection)/(?:[^/]*-)?(${UUID}|[A-Za-z0-9]{10})(?:/|$)`);

const COLORS: Record<string, Color> = { gray: "gray", orange: "clay", yellow: "ochre", green: "moss", blue: "sky", purple: "plum", pink: "rose", red: "rose" };
/** Highlights from before Outline named its colors. */
const OLD_HIGHLIGHTS: Record<string, Color> = {
  "#b4bcc8": "gray", "#fed46a": "clay", "#fdea9b": "ochre", "#b4dc19": "moss", "#3cbefc": "sky", "#c8aff0": "plum", "#ff8fc0": "rose", "#fa551e": "rose",
};
const color = (value: unknown): Color | undefined => (typeof value === "string" ? (COLORS[value] ?? OLD_HIGHLIGHTS[value.toLowerCase()]) : undefined);

const NOTICES: Record<string, { emoji: string; color: Color }> = {
  info: { emoji: "ℹ️", color: "sky" },
  success: { emoji: "✅", color: "moss" },
  tip: { emoji: "💡", color: "ochre" },
  warning: { emoji: "⚠️", color: "clay" },
};

const text = (value: string, marks: JsonMark[] = []): JsonNode[] => (value ? [{ type: "text", text: value, ...(marks.length ? { marks } : {}) }] : []);
const paragraph = (content: JsonNode[] = []): JsonNode => ({ type: "paragraph", ...(content.length ? { content } : {}) });
const nonEmpty = (nodes: JsonNode[]) => (nodes.length ? nodes : [paragraph()]);
/** List items have to start with a line of text. */
const item = (nodes: JsonNode[]) => (nodes[0]?.type === "paragraph" ? nodes : [paragraph(), ...nodes]);
const rawText = (node: JsonNode): string => node.text ?? (node.content ?? []).map(rawText).join("");
const string = (value: unknown) => (typeof value === "string" ? value : "");
const span = (value: unknown) => (Number.isInteger(value) && Number(value) > 0 ? Number(value) : 1);
const size = (value: unknown) => (Number(value) > 0 ? Math.round(Number(value)) : null);

/** Turn the body of an Outline document, as found in a JSON export, into a Mindframe body. */
export function convertDocument(doc: JsonNode, ctx: ConvertContext): JsonNode {
  /** Where a link leads now, or null when it leads nowhere. */
  const target = (href: string): { page?: { id: string; title: string }; href: string } | null => {
    const attachment = ATTACHMENT.exec(href);
    if (attachment) {
      const file = ctx.file(attachment[1]!.toLowerCase());
      return file ? { href: `/files/${file.id}` } : null;
    }
    const page = PAGE.exec(href.replace(/[?#].*$/, ""));
    const known = page && ctx.page(page[1]!);
    if (known) return { page: known, href: `/p/${known.id}` };
    // Addresses without a host pointed into the old workspace.
    if (/^[/#]/.test(href)) {
      if (!href.startsWith("#")) ctx.lost("link", href);
      return null;
    }
    const url = safeUrl(href);
    return url ? { href: url } : null;
  };

  const marksOf = (node: JsonNode): { marks: JsonMark[]; page?: { id: string; title: string } } => {
    const marks: JsonMark[] = [];
    let page: { id: string; title: string } | undefined;
    for (const { type, attrs } of node.marks ?? []) {
      // Code cannot carry other formatting here.
      if (type === "code_inline") return { marks: [{ type: "code" }] };
      if (type === "strong") marks.push({ type: "bold" });
      else if (type === "em") marks.push({ type: "italic" });
      else if (type === "strikethrough") marks.push({ type: "strike" });
      else if (type === "underline") marks.push({ type: "underline" });
      else if (type === "highlight") marks.push({ type: "wash", attrs: { color: color(attrs?.color) ?? "ochre" } });
      else if (type === "text_color" && color(attrs?.color)) marks.push({ type: "ink", attrs: { color: color(attrs?.color) } });
      else if (type === "link") {
        const found = target(string(attrs?.href));
        if (found) marks.push({ type: "link", attrs: { href: found.href } });
        page = found?.page;
      }
    }
    return { marks, page };
  };

  const pageMention = (page: { id: string; title: string }): JsonNode => ({ type: "mention", attrs: { kind: "page", target: page.id, label: page.title } });

  const mention = (attrs: Record<string, unknown>): JsonNode[] => {
    const label = string(attrs.label);
    const model = string(attrs.modelId);
    switch (attrs.type) {
      case "user": {
        const user = ctx.user(model);
        // Without a key, so that editing the page later does not notify people about old mentions.
        if (user) return [{ type: "mention", attrs: { kind: "user", target: user, label } }];
        ctx.lost("person", label);
        return text(`@${label}`);
      }
      case "document":
      case "collection": {
        const page = ctx.page(model);
        if (page) return [pageMention(page)];
        ctx.lost("link", label);
        return text(label);
      }
      case "date": {
        const day = /^\d{4}-\d{2}-\d{2}/.exec(model)?.[0];
        return day ? [{ type: "mention", attrs: { kind: "date", target: day, label: day } }] : text(label);
      }
      case "group":
        return text(`@${label}`);
      default: {
        const href = safeUrl(attrs.href);
        return text(label || (href ?? ""), href && /^https?:/.test(href) ? [{ type: "link", attrs: { href } }] : []);
      }
    }
  };

  const fileBlock = (id: string, name: string): JsonNode => {
    const file = ctx.file(id);
    if (!file) return paragraph(text(name));
    return { type: "fileBlock", attrs: { fileid: file.id, name: file.name, size: file.size, mime: file.mime } };
  };

  const image = (attrs: Record<string, unknown>): JsonNode[] => {
    const source = string(attrs.src);
    const caption = string(attrs.alt);
    const attachment = ATTACHMENT.exec(source);
    if (attachment) {
      const file = ctx.file(attachment[1]!.toLowerCase());
      if (!file) return caption ? [paragraph(text(caption))] : [];
      if (!isShownImage(file.mime)) return [{ type: "fileBlock", attrs: { fileid: file.id, name: file.name, size: file.size, mime: file.mime } }];
      return [{ type: "imageBlock", attrs: { fileid: file.id, width: size(attrs.width), caption } }];
    }
    const url = /^https?:/i.test(source) ? safeUrl(source) : null;
    if (url) return [{ type: "imageBlock", attrs: { url, width: size(attrs.width), caption } }];
    ctx.lost("image", caption);
    return [];
  };

  const inline = (node: JsonNode): JsonNode[] => {
    switch (node.type) {
      case "text": {
        const { marks, page } = marksOf(node);
        const words = node.text ?? "";
        // A bare link to a page becomes a real reference, which also shows up under "Linked from".
        if (page && (words.trim() === page.title || /^(https?:\/\/|\/doc\/)\S+$/.test(words))) return [pageMention(page)];
        return text(words, marks);
      }
      case "br":
        return [{ type: "hardBreak" }];
      case "emoji": {
        const name = string(node.attrs?.["data-name"]);
        const character = emojiNamed(name);
        if (!character) ctx.lost("emoji", name);
        return text(character ?? "");
      }
      case "math_inline":
        return rawText(node) ? [{ type: "inlineMath", attrs: { latex: rawText(node) } }] : [];
      case "mention":
        return mention(node.attrs ?? {});
      default:
        ctx.lost("block", node.type);
        return text(rawText(node));
    }
  };

  /** Images stand between words in Outline, and are blocks here. */
  const textBlock = (node: JsonNode, make: (content: JsonNode[]) => JsonNode): JsonNode[] => {
    const result: JsonNode[] = [];
    let run: JsonNode[] = [];
    const flush = () => {
      if (run.some((child) => child.type !== "text" || child.text!.trim())) result.push(make(run));
      run = [];
    };
    for (const child of node.content ?? []) {
      if (child.type === "image") {
        flush();
        result.push(...image(child.attrs ?? {}));
      } else run.push(...inline(child));
    }
    flush();
    return result.length ? result : [make([])];
  };

  const block = (node: JsonNode): JsonNode[] => {
    const attrs = node.attrs ?? {};
    switch (node.type) {
      case "paragraph":
        return textBlock(node, paragraph);
      case "heading":
        return textBlock(node, (content) => ({ type: "heading", attrs: { level: Math.min(3, span(attrs.level)) }, ...(content.length ? { content } : {}) }));
      case "bullet_list":
        return list("bulletList", "listItem", node);
      case "ordered_list": {
        const type = attrs.listStyle === "lower-alpha" ? "a" : attrs.listStyle === "upper-alpha" ? "A" : null;
        return list("orderedList", "listItem", node, { start: Number.isInteger(attrs.order) ? attrs.order : 1, type });
      }
      case "checkbox_list":
        return list("taskList", "taskItem", node);
      case "blockquote":
        return [{ type: "blockquote", content: nonEmpty(blocks(node.content)) }];
      case "container_notice":
        return [{ type: "callout", attrs: NOTICES[string(attrs.style)] ?? NOTICES.info, content: nonEmpty(blocks(node.content)) }];
      case "container_toggle": {
        const [first, ...rest] = node.content ?? [];
        const summary = first ? inlineText(first) : "";
        return [
          {
            type: "details",
            content: [
              { type: "detailsSummary", ...(summary ? { content: text(summary) } : {}) },
              { type: "detailsContent", content: nonEmpty(blocks(rest)) },
            ],
          },
        ];
      }
      case "code_block":
      case "code_fence": {
        const language = string(attrs.language);
        return [{ type: "codeBlock", attrs: { language: language && language !== "none" ? language : null }, content: text(rawText(node)) }];
      }
      case "math_block":
        return [{ type: "blockMath", attrs: { latex: rawText(node) } }];
      case "hr":
        return [{ type: "horizontalRule" }];
      case "table": {
        const rows = (node.content ?? []).filter((row) => row.content?.length).map(tableRow);
        return rows.length ? [{ type: "table", content: rows }] : [];
      }
      case "attachment":
      case "video": {
        const id = ATTACHMENT.exec(string(attrs.href ?? attrs.src))?.[1] ?? string(attrs.id);
        return [fileBlock(id.toLowerCase(), string(attrs.title))];
      }
      case "embed": {
        const url = safeUrl(attrs.href);
        return url && /^https?:/.test(url) ? [{ type: "embed", attrs: { url, height: size(attrs.height) } }] : [];
      }
      case "image":
        return image(attrs);
      default:
        ctx.lost("block", node.type);
        if (node.content?.some((child) => child.type !== "text")) return blocks(node.content);
        return rawText(node) ? [paragraph(text(rawText(node)))] : [];
    }
  };

  /** The words of a line, for places that hold nothing else. */
  const inlineText = (node: JsonNode): string =>
    (node.content ?? [])
      .flatMap((child) => (child.type === "image" ? [] : inline(child)))
      .map((child) => child.text ?? string(child.attrs?.label ?? child.attrs?.latex) ?? "")
      .join("");

  const list = (type: string, itemType: string, node: JsonNode, attrs?: Record<string, unknown>): JsonNode[] => {
    const items = (node.content ?? []).map((child) => ({
      type: itemType,
      ...(itemType === "taskItem" ? { attrs: { checked: child.attrs?.checked === true } } : {}),
      content: item(blocks(child.content)),
    }));
    return items.length ? [{ type, ...(attrs ? { attrs } : {}), content: items }] : [];
  };

  const tableRow = (row: JsonNode): JsonNode => ({
    type: "tableRow",
    content: (row.content ?? []).map((cell) => {
      const { colspan, rowspan, colwidth, alignment } = cell.attrs ?? {};
      const widths = Array.isArray(colwidth) && colwidth.length === span(colspan) && colwidth.every((width) => size(width)) ? colwidth.map(size) : null;
      return {
        type: cell.type === "th" ? "tableHeader" : "tableCell",
        attrs: { colspan: span(colspan), rowspan: span(rowspan), colwidth: widths, align: ["left", "center", "right"].includes(string(alignment)) ? alignment : null },
        content: nonEmpty(blocks(cell.content)),
      };
    }),
  });

  const blocks = (nodes: JsonNode[] | undefined): JsonNode[] => (nodes ?? []).flatMap(block);

  return { type: "doc", content: nonEmpty(blocks(doc.content)) };
}
