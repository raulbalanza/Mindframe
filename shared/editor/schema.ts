import { Extension, Mark, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { isColor } from "../colors.ts";
import { safeUrl } from "../urls.ts";

/**
 * The document schema. The server uses it as is; the web editor extends the
 * same nodes with views and behaviour. Changing a node name or attribute
 * here changes the stored format.
 */

const data = (name: string, fallback: unknown = null) => ({
  default: fallback,
  parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? fallback,
  renderHTML: (attributes: Record<string, unknown>) =>
    attributes[name] === null || attributes[name] === undefined ? {} : { [`data-${name}`]: String(attributes[name]) },
});

const numeric = (name: string) => ({
  ...data(name),
  parseHTML: (element: HTMLElement) => Number(element.getAttribute(`data-${name}`)) || null,
});

function atom(name: string, attributes: Record<string, object>, extra: object = {}) {
  return Node.create({
    name,
    group: "block",
    atom: true,
    draggable: true,
    ...extra,
    addAttributes: () => attributes,
    parseHTML: () => [{ tag: `div[data-block="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-block": name }, HTMLAttributes)],
  });
}

/** A child page, or a link to any page, shown as a block. */
export const Subpage = atom("subpage", { pageid: data("pageid") });
/** A database shown inside a page. */
export const DatabaseBlock = atom("databaseBlock", { pageid: data("pageid") });
export const FileBlock = atom("fileBlock", {
  fileid: data("fileid"),
  name: data("name", ""),
  size: numeric("size"),
  mime: data("mime", ""),
});
export const ImageBlock = atom("imageBlock", {
  fileid: data("fileid"),
  /** Only for images hosted elsewhere. */
  url: data("url"),
  width: numeric("width"),
  caption: data("caption", ""),
});
/** An Excalidraw drawing. The file is a picture (SVG) that has the drawing itself inside, so it can be edited again. */
export const Drawing = atom("drawing", {
  fileid: data("fileid"),
  width: numeric("width"),
  caption: data("caption", ""),
  /** What is written in the drawing, for the search. */
  text: data("text", ""),
  /** Set when there are photos in it, whose colors must not be turned around in dark mode. */
  photos: data("photos"),
});
export const Embed = atom("embed", { url: data("url"), height: numeric("height") });
export const TableOfContents = atom("tableOfContents", {});

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ emoji: data("emoji", "💡"), color: data("color", "gray") }),
  parseHTML: () => [{ tag: 'div[data-block="callout"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-block": "callout" }, HTMLAttributes), 0],
});

export const Column = Node.create({
  name: "column",
  content: "block+",
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-block="column"]' }],
  renderHTML: () => ["div", { "data-block": "column" }, 0],
});

export const Columns = Node.create({
  name: "columns",
  group: "block",
  content: "column{2,4}",
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-block="columns"]' }],
  renderHTML: () => ["div", { "data-block": "columns" }, 0],
});

/** A person, a page or a date inside a line of text. */
export const Mention = Node.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    kind: data("kind", "user"),
    target: data("target"),
    label: data("label", ""),
    /** Tells two mentions of the same person apart, so each notifies once. */
    key: data("key"),
  }),
  parseHTML: () => [{ tag: "span[data-mention]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "span",
    mergeAttributes({ "data-mention": "" }, HTMLAttributes),
    `${node.attrs.kind === "user" ? "@" : ""}${node.attrs.label}`,
  ],
});

const colorMark = (name: "ink" | "wash") =>
  Mark.create({
    name,
    addAttributes: () => ({
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute(`data-${name}`);
          return isColor(value) ? value : null;
        },
        renderHTML: (attributes: Record<string, unknown>) =>
          isColor(attributes.color) ? { [`data-${name}`]: attributes.color } : {},
      },
    }),
    parseHTML: () => [{ tag: `span[data-${name}]` }],
    renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
  });
/** Text color. */
export const Ink = colorMark("ink");
/** Highlight behind text. */
export const Wash = colorMark("wash");

/** Blocks that carry an id, so they can be linked to. */
export const BLOCKS_WITH_ID = [
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
  "callout",
  "details",
  "table",
  "columns",
  "imageBlock",
  "drawing",
  "fileBlock",
  "embed",
  "databaseBlock",
  "subpage",
  "blockMath",
];

/** Colors for whole blocks, plus the id attribute. */
export const BlockAttributes = Extension.create({
  name: "blockAttributes",
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "heading", "blockquote", "bulletList", "orderedList", "taskList"],
      attributes: { ink: data("ink"), wash: data("wash") },
    },
    {
      types: BLOCKS_WITH_ID,
      attributes: { id: { ...data("id"), keepOnSplit: false } },
    },
  ],
});

export const starterOptions = {
  undoRedo: false,
  heading: { levels: [1, 2, 3] as [1, 2, 3] },
  link: {
    openOnClick: false,
    defaultProtocol: "https",
    isAllowedUri: (url: string) => safeUrl(url) !== null || /^[\w-]+(\.[\w-]+)+/.test(url),
    HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
  },
} as const;

export const tableExtensions = [Table.configure({ resizable: true }), TableRow, TableHeader, TableCell];
export const taskExtensions = [TaskList, TaskItem.configure({ nested: true })];

export const schemaExtensions: Extensions = [
  StarterKit.configure(starterOptions),
  ...taskExtensions,
  ...tableExtensions,
  Details.configure({ persist: false }),
  DetailsSummary,
  DetailsContent,
  BlockMath,
  InlineMath,
  Subpage,
  DatabaseBlock,
  FileBlock,
  ImageBlock,
  Drawing,
  Embed,
  TableOfContents,
  Callout,
  Columns,
  Column,
  Mention,
  Ink,
  Wash,
  BlockAttributes,
];
