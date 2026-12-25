import { isTag, isText, type ChildNode, type Element } from "domhandler";
import type { Color } from "../../shared/colors.ts";
import type { JsonMark, JsonNode } from "../../shared/editor/json.ts";
import { isShownImage } from "../../shared/files.ts";
import { embedUrl, safeUrl } from "../../shared/urls.ts";
import { isTable } from "./archive.ts";
import { classes, elements, find, findAll, has, refOf, textOf, type Ref } from "./html.ts";

/** What could not be brought over as it was. */
export type Lost = "file" | "link" | "person" | "emoji" | "icon" | "cover" | "description";

export interface PageRef {
  id: string;
  title: string;
}
export interface ConvertContext {
  /** The folder the page was in, which its links start from. */
  folder: string;
  page: (ref: Ref) => PageRef | undefined;
  /** A file in the export, as a file of the page that is being converted. */
  file: (ref: Ref) => { id: string; name: string; mime: string; size: number } | undefined;
  /** The database that a table on this page shows. */
  database: (table: number) => string | undefined;
  person: (name: string) => string | undefined;
  /** The day in a text, if it is one day without a time. */
  day: (text: string) => string | undefined;
  lost: (what: Lost, name: string) => void;
}

const COLORS: Record<string, Color> = { gray: "gray", brown: "clay", orange: "clay", yellow: "ochre", green: "moss", blue: "sky", purple: "plum", pink: "rose", red: "rose" };
/** Notion has some names for the same colors in tags, such as “opaquegray” or “uiBlue”. */
export const colorOf = (name: string): Color => Object.entries(COLORS).find(([color]) => name.toLowerCase().includes(color))?.[1] ?? "gray";
/** “block-color-red” and “highlight-red_background” color the text or what is behind it. */
function coloring(element: Element): { ink?: Color; wash?: Color } {
  for (const name of classes(element)) {
    const [, color, behind] = /^(?:block-color|highlight)-([a-z]+)(_background)?$/.exec(name) ?? [];
    if (color && COLORS[color]) return behind ? { wash: COLORS[color] } : { ink: COLORS[color] };
  }
  return {};
}

const LANGUAGES: Record<string, string | null> = {
  "plain text": null, "c++": "cpp", "c#": "csharp", "f#": "fsharp", "objective-c": "objectivec", "visual basic": "vbnet", "vb.net": "vbnet", html: "xml", shell: "bash", docker: "dockerfile", "java/c/c++/c#": "java", latex: "latex", webassembly: "wasm",
};

const isSpace = (node: ChildNode) => isText(node) && !node.data.trim();
const paragraph = (content: JsonNode[] = [], attrs: object = {}): JsonNode => ({ type: "paragraph", ...(Object.keys(attrs).length ? { attrs: { ...attrs } } : {}), ...(content.length ? { content } : {}) });
const nonEmpty = (nodes: JsonNode[]) => (nodes.length ? nodes : [paragraph()]);
/** List items have to start with a line of text. */
const item = (nodes: JsonNode[]) => (nodes[0]?.type === "paragraph" ? nodes : [paragraph(), ...nodes]);
const equation = (element: Element) => {
  const source = find([element], (child) => child.name === "annotation");
  return source ? textOf(source.children).trim() : "";
};
const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "figure", "div", "details", "pre", "table", "nav", "hr", "aside", "section", "article", "header", "iframe", "video", "audio"]);
const isEquation = (element: Element) => has(element, "notion-text-equation-token") || has(element, "katex");

/** Turn the body of a page in an HTML export of Notion into a Mindframe body. */
export function convertBody(body: ChildNode[], ctx: ConvertContext): JsonNode {
  const tables = findAll(body, isTable);

  const pageMention = (page: PageRef): JsonNode => ({ type: "mention", attrs: { kind: "page", target: page.id, label: page.title } });

  const link = (element: Element, marks: JsonMark[]): JsonNode[] => {
    const ref = refOf(ctx.folder, element.attribs.href ?? "");
    const words = textOf(element.children);
    const page = ctx.page(ref);
    if (page) return !words.trim() || words.trim() === page.title || words.trim() === ref.url ? [pageMention(page)] : inline(element.children, [...marks, { type: "link", attrs: { href: `/p/${page.id}` } }]);
    const file = ref.path && !ref.notionId ? ctx.file(ref) : undefined;
    const href = file ? `/files/${file.id}` : ref.url ? safeUrl(ref.url) : null;
    if (href) return inline(element.children, [...marks, { type: "link", attrs: { href } }]);
    if (!file && (ref.path || ref.notionId)) ctx.lost(ref.path && !ref.notionId ? "file" : "link", words.trim() || ref.path || "");
    return inline(element.children, marks);
  };

  const inline = (nodes: ChildNode[], marks: JsonMark[] = []): JsonNode[] =>
    nodes.flatMap((node): JsonNode[] => {
      if (isText(node)) {
        // Code cannot carry other formatting here.
        const kept = marks.some((mark) => mark.type === "code") ? [{ type: "code" }] : marks.filter((mark, index) => marks.findLastIndex((other) => other.type === mark.type) === index);
        return node.data.split("\n").flatMap((line, index): JsonNode[] => [...(index ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line, ...(kept.length ? { marks: kept } : {}) }] : [])]);
      }
      if (!isTag(node)) return [];
      const inside = (mark: JsonMark) => inline(node.children, [...marks, mark]);
      if (isEquation(node)) return equation(node) ? [{ type: "inlineMath", attrs: { latex: equation(node) } }] : [];
      if (has(node, "user")) {
        const name = textOf(node);
        const person = ctx.person(name);
        // Without a key, so that editing the page later does not notify people about old mentions.
        if (person) return [{ type: "mention", attrs: { kind: "user", target: person, label: name } }];
        if (name) ctx.lost("person", name);
        return name ? [{ type: "text", text: `@${name}` }] : [];
      }
      switch (node.name) {
        case "br":
          return [{ type: "hardBreak" }];
        case "strong":
        case "b":
          return inside({ type: "bold" });
        case "em":
        case "i":
          return inside({ type: "italic" });
        case "del":
        case "s":
          return inside({ type: "strike" });
        case "u":
          return inside({ type: "underline" });
        case "code":
          return inside({ type: "code" });
        case "mark": {
          const { ink, wash } = coloring(node);
          return ink ? inside({ type: "ink", attrs: { color: ink } }) : wash ? inside({ type: "wash", attrs: { color: wash } }) : inline(node.children, marks);
        }
        case "a":
          return link(node, marks);
        case "time": {
          const words = textOf(node);
          const day = ctx.day(words);
          return day ? [{ type: "mention", attrs: { kind: "date", target: day, label: day } }] : inline([...node.children].map((child) => (isText(child) ? ({ ...child, type: child.type, data: child.data.replace(/@/g, "") } as ChildNode) : child)), marks);
        }
        case "img":
          // Emoji that somebody uploaded, in the middle of a line.
          if (!has(node, "user-icon")) ctx.lost("emoji", node.attribs.alt || "an emoji");
          return [];
        case "style":
        case "script":
        case "svg":
          return [];
        case "span":
          return has(node, "icon") ? [] : /border-bottom/.test(node.attribs.style ?? "") ? inside({ type: "underline" }) : inline(node.children, marks);
        default:
          return inline(node.children, marks);
      }
    });

  /** A line without the breaks and spaces at its ends that only come from the HTML. */
  const line = (nodes: ChildNode[]): JsonNode[] => {
    const content = inline(nodes);
    while (content.at(-1)?.type === "hardBreak") content.pop();
    while (content[0]?.type === "hardBreak") content.shift();
    const [first] = content;
    if (first?.type !== "text") return content;
    const text = first.text!.trimStart();
    return text ? [{ ...first, text }, ...content.slice(1)] : content.slice(1);
  };
  const words = (nodes: ChildNode[]) =>
    line(nodes).flatMap((node): JsonNode[] => (node.type === "text" ? [node] : node.type === "hardBreak" ? [{ type: "text", text: " " }] : [{ type: "text", text: String(node.attrs?.label ?? node.attrs?.latex ?? "") }])).filter((node) => node.text);

  const media = (ref: Ref, caption: string, width: number | null, name: string): JsonNode[] => {
    if (ref.path) {
      const file = ctx.file(ref);
      if (!file) ctx.lost("file", ref.path.split("/").at(-1)!);
      if (!file) return caption || name ? [paragraph([{ type: "text", text: caption || name }])] : [];
      if (isShownImage(file.mime)) return [{ type: "imageBlock", attrs: { fileid: file.id, width, caption } }];
      return [{ type: "fileBlock", attrs: { fileid: file.id, name: file.name, size: file.size, mime: file.mime } }, ...(caption ? [paragraph([{ type: "text", text: caption }])] : [])];
    }
    return [];
  };

  const figure = (element: Element): JsonNode[] => {
    const captionNode = find(element.children, (child) => child.name === "figcaption");
    const caption = captionNode ? textOf(captionNode.children).trim() : "";
    const image = find(element.children, (child) => child.name === "img" && !has(child, "icon") && !has(child, "bookmark-image"));
    const anchor = find(element.children, (child) => child.name === "a" && Boolean(child.attribs.href));
    const isBookmark = Boolean(find(element.children, (child) => has(child, "bookmark")));
    if (has(element, "equation")) return equation(element) ? [{ type: "blockMath", attrs: { latex: equation(element) } }] : [];
    if (image && (has(element, "image") || !anchor)) {
      const ref = refOf(ctx.folder, image.attribs.src ?? "");
      const width = Math.round(Number(/width:\s*([\d.]+)px/.exec(image.attribs.style ?? "")?.[1])) || null;
      if (!ref.url) return media(ref, caption, width, "");
      const url = /^https?:/i.test(ref.url) ? safeUrl(ref.url) : null;
      // Links to the storage of Notion work for an hour only.
      if (url && !/[?&]X-Amz-/i.test(url)) return [{ type: "imageBlock", attrs: { url, width, caption } }];
      ctx.lost("file", caption || "an image");
      return caption ? [paragraph([{ type: "text", text: caption }])] : [];
    }
    if (anchor) {
      const ref = refOf(ctx.folder, anchor.attribs.href!);
      const page = ctx.page(ref);
      if (page) return [{ type: "subpage", attrs: { pageid: page.id } }];
      if (ref.path && !ref.notionId) return media(ref, caption, null, textOf(anchor.children).trim());
      const url = ref.url && safeUrl(ref.url);
      const below = caption ? [paragraph(line(captionNode!.children))] : [];
      if (!url) return [paragraph(link(anchor, [])), ...below];
      if (!isBookmark && /^https:/.test(url) && embedUrl(url) !== url) return [{ type: "embed", attrs: { url, height: null } }, ...below];
      const part = (name: string) => textOf(find(anchor.children, (child) => has(child, name))?.children ?? []).replace(/\s+/g, " ").trim();
      const description = part("bookmark-description");
      const label = part("bookmark-title") || (has(anchor, "bookmark") ? "" : textOf(anchor.children).trim()) || url;
      return [paragraph([{ type: "text", text: label, marks: [{ type: "link", attrs: { href: url } }] }, ...(description ? [{ type: "hardBreak" }, { type: "text", text: description }] : [])]), ...below];
    }
    // Older exports have some addresses as plain text.
    const address = textOf(find(element.children, (child) => has(child, "source"))?.children ?? []).trim();
    const url = /^https?:\/\/\S+$/.test(address) && safeUrl(address);
    if (url) {
      const known = /^https:/.test(url) && embedUrl(url) !== url;
      return [known ? { type: "embed", attrs: { url, height: null } } : paragraph([{ type: "text", text: address, marks: [{ type: "link", attrs: { href: url } }] }]), ...(caption ? [paragraph(line(captionNode!.children))] : [])];
    }
    return blocks(element.children);
  };

  const callout = (element: Element): JsonNode[] => {
    const parts = elements(element.children);
    const badge = parts.length > 1 ? find([parts[0]!], (child) => has(child, "icon")) : undefined;
    const emoji = badge?.children.map((child) => (isText(child) ? child.data : "")).join("").trim();
    const { wash, ink } = coloring(element);
    return [{ type: "callout", attrs: { emoji: emoji || "💡", color: wash ?? ink ?? "gray" }, content: nonEmpty(blocks(badge ? parts.slice(1).flatMap((part) => part.children) : element.children)) }];
  };

  const details = (element: Element): JsonNode[] => {
    const summary = elements(element.children).find((child) => child.name === "summary");
    const title = summary ? words(summary.children) : [];
    return [
      {
        type: "details",
        content: [
          { type: "detailsSummary", ...(title.length ? { content: title } : {}) },
          { type: "detailsContent", content: nonEmpty(blocks(element.children.filter((child) => child !== summary))) },
        ],
      },
    ];
  };

  /** Notion writes every item as a list of its own. */
  const lists = (group: Element[]): JsonNode[] => {
    const first = group[0]!;
    const items = group.flatMap((list) => elements(list.children).filter((child) => child.name === "li"));
    if (has(first, "toggle")) return items.flatMap((entry) => blocks(entry.children));
    const isTask = has(first, "to-do-list");
    const content = items.map((entry) => {
      const box = isTask ? find(entry.children, (child) => has(child, "checkbox")) : undefined;
      return {
        type: isTask ? "taskItem" : "listItem",
        ...(isTask ? { attrs: { checked: has(box, "checkbox-on") } } : {}),
        content: item(blocks(entry.children.filter((child) => child !== box))),
      };
    });
    if (!content.length) return [];
    const colors = group.length === 1 ? coloring(first) : {};
    if (isTask) return [{ type: "taskList", attrs: colors, content }];
    if (first.name === "ul") return [{ type: "bulletList", attrs: colors, content }];
    return [{ type: "orderedList", attrs: { ...colors, start: Number(first.attribs.start) || 1 }, content }];
  };
  const continues = (before: Element, next: Element, items: number) =>
    before.name === next.name && ["toggle", "to-do-list"].every((name) => has(before, name) === has(next, name)) && (next.name === "ul" || !next.attribs.start || Number(next.attribs.start) === (Number(before.attribs.start) || 1) + items);

  const simpleTable = (element: Element): JsonNode[] => {
    const rows = findAll(element.children, (child) => child.name === "tr");
    const cells = rows.map((row) => elements(row.children).filter((cell) => ["td", "th"].includes(cell.name)));
    const width = Math.max(0, ...cells.map((row) => row.length));
    if (!width) return [];
    return [
      {
        type: "table",
        content: cells.map((row) => ({
          type: "tableRow",
          content: Array.from({ length: width }, (_, index) => {
            const cell = row[index];
            const size = Math.round(Number(/width:\s*([\d.]+)px/.exec(cell?.attribs.style ?? "")?.[1])) || null;
            return { type: cell?.name === "th" ? "tableHeader" : "tableCell", attrs: { colwidth: size ? [size] : null }, content: nonEmpty(cell ? blocks(cell.children) : []) };
          }),
        })),
      },
    ];
  };

  const columns = (element: Element): JsonNode[] => {
    const all = findAll(element.children, (child) => has(child, "column")).map((column) => ({ type: "column", content: nonEmpty(blocks(column.children)) }));
    const result: JsonNode[] = [];
    // There is room for four next to each other.
    for (let index = 0; index < all.length; index += 4) {
      const group = all.slice(index, index + 4);
      result.push(...(group.length > 1 ? [{ type: "columns", content: group }] : group[0]!.content));
    }
    return result;
  };

  const block = (element: Element): JsonNode[] => {
    if (isTable(element)) {
      const pageid = ctx.database(tables.indexOf(element));
      return pageid ? [{ type: "databaseBlock", attrs: { pageid } }] : simpleTable(element);
    }
    if (has(element, "callout")) return callout(element);
    if (has(element, "column-list")) return columns(element);
    switch (element.name) {
      case "p": {
        const content = line(element.children);
        // Closing a line after what is indented below it leaves an empty one behind. Those that people made have an id.
        return content.length || element.attribs.id ? [paragraph(content, coloring(element))] : [];
      }
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const content = line(element.children);
        return [{ type: "heading", attrs: { level: Math.min(3, Number(element.name[1])), ...coloring(element) }, ...(content.length ? { content } : {}) }];
      }
      case "blockquote":
        return [{ type: "blockquote", attrs: coloring(element), content: nonEmpty(blocks(element.children)) }];
      case "details":
        return details(element);
      case "figure":
        return figure(element);
      case "hr":
        return [{ type: "horizontalRule" }];
      case "nav":
        return [{ type: "tableOfContents" }];
      case "table":
        return simpleTable(element);
      case "pre": {
        const code = find(element.children, (child) => child.name === "code") ?? element;
        const name = (/language-(.+)$/.exec(code.attribs.class ?? "")?.[1] ?? "").toLowerCase().trim();
        const text = textOf(code.children);
        return [{ type: "codeBlock", attrs: { language: name in LANGUAGES ? LANGUAGES[name] : name.replace(/\s+/g, "") || null }, ...(text ? { content: [{ type: "text", text }] } : {}) }];
      }
      case "iframe":
      case "video":
      case "audio": {
        const ref = refOf(ctx.folder, element.attribs.src ?? find(element.children, (child) => child.name === "source")?.attribs.src ?? "");
        const url = ref.url && safeUrl(ref.url);
        return url ? [{ type: "embed", attrs: { url, height: null } }] : media(ref, "", null, "");
      }
      default:
        return blocks(element.children);
    }
  };

  const blocks = (nodes: ChildNode[]): JsonNode[] => {
    const result: JsonNode[] = [];
    let run: ChildNode[] = [];
    const flush = () => {
      const filled = run.filter((node) => !isSpace(node));
      const [only] = filled;
      const page = filled.length === 1 && isTag(only!) && only.name === "a" ? ctx.page(refOf(ctx.folder, only.attribs.href ?? "")) : undefined;
      // A page inside this one stands on a line of its own.
      if (page) result.push({ type: "subpage", attrs: { pageid: page.id } });
      else if (filled.length) {
        const content = line(run);
        const only = content.length === 1 && content[0]!.type === "text" ? content[0]!.text!.trim() : "-";
        if (content.length && only) result.push(paragraph(content));
      }
      run = [];
    };
    // Some exports wrap blocks to set the direction of the text.
    const flat = nodes.flatMap(function open(node): ChildNode[] {
      return isTag(node) && node.name === "div" && /display:\s*contents/.test(node.attribs.style ?? "") ? node.children.flatMap(open) : [node];
    });
    for (let index = 0; index < flat.length; index++) {
      const node = flat[index]!;
      if (!isTag(node) || (!BLOCKS.has(node.name) && !isTable(node))) {
        run.push(node);
        continue;
      }
      flush();
      if (node.name !== "ul" && node.name !== "ol") {
        result.push(...block(node));
        continue;
      }
      const group = [node];
      let items = elements(node.children).length;
      for (let next = index + 1; next < flat.length; next++) {
        const other = flat[next]!;
        if (isSpace(other)) continue;
        if (!isTag(other) || !continues(node, other, items)) break;
        group.push(other);
        items += elements(other.children).length;
        index = next;
      }
      result.push(...lists(group));
    }
    flush();
    return result;
  };

  return { type: "doc", content: nonEmpty(blocks(body)) };
}
