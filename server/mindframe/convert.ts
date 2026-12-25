import { TITLE_ID, viewConfigSchema, type PropertyType, type ViewConfig } from "../../shared/database.ts";
import type { JsonNode } from "../../shared/editor/json.ts";

/** Where things of the export are now. Each answers undefined for what is not here. */
export interface Places {
  page: (id: string) => { id: string; title: string } | undefined;
  person: (id: string) => string | undefined;
  /** Counts the file as used. */
  file: (id: string) => string | undefined;
  /** The address of a page, if this is a link to one of the pages in the export. */
  link: (href: string) => string | undefined;
}

const string = (value: unknown) => (typeof value === "string" ? value : "");
const paragraph = (text: string): JsonNode => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });

/** The same body, with everything it points to in its new place. What it points to in vain becomes text. */
export function convertBody(node: JsonNode, places: Places): JsonNode {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case "text": {
      const marks = node.marks?.map((mark) => {
        const href = mark.type === "link" && places.link(string(mark.attrs?.href));
        return href ? { ...mark, attrs: { ...mark.attrs, href } } : mark;
      });
      return marks ? { ...node, marks } : node;
    }
    case "mention": {
      const { kind } = attrs;
      const target = string(attrs.target);
      const label = string(attrs.label);
      const instead = (text: string): JsonNode => ({ type: "text", text, ...(node.marks && { marks: node.marks }) });
      if (kind === "page") {
        const page = places.page(target);
        // Not by its name, because it can be a private page that was left out.
        return page ? { ...node, attrs: { kind, target: page.id, label: page.title || "Untitled" } } : instead("Private page");
      }
      if (kind === "user") {
        const person = places.person(target);
        // Without a key, so that editing the page later does not notify people about old mentions.
        return person ? { ...node, attrs: { kind, target: person, label } } : instead(`@${label}`);
      }
      return node;
    }
    case "subpage":
    case "databaseBlock": {
      const page = places.page(string(attrs.pageid));
      return page ? { ...node, attrs: { ...attrs, pageid: page.id } } : paragraph("");
    }
    case "imageBlock":
    case "drawing":
    case "fileBlock": {
      if (!attrs.fileid) return node;
      const file = places.file(string(attrs.fileid));
      return file ? { ...node, attrs: { ...attrs, fileid: file } } : paragraph(string(attrs.name) || string(attrs.caption));
    }
    default:
      return node.content ? { ...node, content: node.content.map((child) => convertBody(child, places)) } : node;
  }
}

/** Mentions in comments are written as @[Name](id). */
export const convertComment = (body: string, places: Places): string =>
  body.replace(/@\[([^\]]*)\]\(([^)\s]+)\)/g, (_, name: string, id: string) => {
    const person = places.person(id);
    return person ? `@[${name}](${person})` : `@${name}`;
  });

/** The settings of a view, for the new ids of its properties. */
export function convertView(config: unknown, columns: Map<string, { id: string; type: PropertyType }>, places: Places): ViewConfig {
  const parsed = viewConfigSchema.safeParse(config ?? {});
  if (!parsed.success) return {};
  const { filters, sorts, groupBy, dateBy, hidden, widths, calculations, ...rest } = parsed.data;
  const idOf = (id: string) => (id === TITLE_ID ? id : columns.get(id)?.id);
  const renamed = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).flatMap(([id, value]) => (idOf(id) ? [[idOf(id)!, value]] : [])));
  return {
    ...rest,
    ...(filters && {
      filters: filters.flatMap((rule) => {
        const propertyId = idOf(rule.propertyId);
        const type = columns.get(rule.propertyId)?.type;
        const names = type === "relation" ? (id: string) => places.page(id)?.id : type === "person" || type === "created_by" || type === "updated_by" ? places.person : null;
        const value = names && rule.value ? names(String(rule.value)) : rule.value;
        // Looking for somebody who is not here would hide everything.
        return propertyId && value !== undefined ? [{ ...rule, propertyId, value }] : [];
      }),
    }),
    ...(sorts && { sorts: sorts.flatMap((sort) => (idOf(sort.propertyId) ? [{ ...sort, propertyId: idOf(sort.propertyId)! }] : [])) }),
    ...(groupBy && { groupBy: idOf(groupBy) ?? null }),
    ...(dateBy && { dateBy: idOf(dateBy) ?? null }),
    ...(hidden && { hidden: hidden.flatMap((id) => idOf(id) ?? []) }),
    ...(widths && { widths: renamed(widths) }),
    ...(calculations && { calculations: renamed(calculations) }),
  };
}
