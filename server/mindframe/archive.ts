import path from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import { LEVELS } from "../../shared/access.ts";
import type { JsonNode } from "../../shared/editor/json.ts";
import { breathe } from "../imports/write.ts";
import { NotAZipError, openZip } from "../imports/zip.ts";
import { badRequest } from "../lib/errors.ts";

/** The newest version of `docs/export-format.md` that can be read here. */
const VERSION = 1;
const MAX_JSON = 200 * 1024 * 1024;

const date = z.string().nullish().transform((value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null));
const words = z.string().nullish().transform((value) => value ?? "");
const flag = z.boolean().nullish().transform((value) => value ?? false);
const id = z.string().min(1).max(100);
const someId = id.nullish().transform((value) => value ?? null);
const list = <T extends z.ZodType>(entry: T) => z.array(entry).nullish().transform((value) => value ?? []);

/** Only its shape. Whether it is a page that Mindframe can show is checked when it is converted. */
function isNode(value: unknown): value is JsonNode {
  if (typeof value !== "object" || value === null) return false;
  const { type, attrs, content, marks, text } = value as Record<string, unknown>;
  return (
    typeof type === "string" &&
    (attrs == null || typeof attrs === "object") &&
    (content == null || (Array.isArray(content) && content.every(isNode))) &&
    (marks == null || (Array.isArray(marks) && marks.every(isNode))) &&
    (text == null || typeof text === "string")
  );
}

const manifestSchema = z.object({
  url: words,
  sections: list(z.object({ id, name: words })),
  people: list(z.object({ id, name: words, email: words })),
  pages: z.array(z.object({ id, parentId: someId })),
  files: list(z.object({ id, pageId: someId, name: words, mime: words, path: z.string().nullish() })),
});
const pageSchema = z.object({
  kind: z.enum(["page", "database"]),
  sectionId: someId,
  title: words,
  icon: words,
  cover: words,
  template: flag,
  index: flag,
  locked: flag,
  fullWidth: flag,
  smallText: flag,
  createdAt: date,
  createdBy: someId,
  updatedAt: date,
  updatedBy: someId,
  archivedAt: date,
  // What cannot be understood must not open a page to more people.
  access: z.object({ mode: z.enum(["workspace", "private"]).catch("private"), level: z.enum(LEVELS).nullish().catch("view"), ownerId: someId }).nullish().transform((value) => value ?? null),
  sharedWith: list(z.object({ personId: id, level: z.enum(LEVELS).catch("view") })),
  properties: z.record(z.string(), z.unknown()).nullish().transform((value) => value ?? {}),
  database: z
    .object({
      properties: list(z.object({ id, name: words, type: z.string(), config: z.unknown().optional() })),
      views: list(z.object({ name: words, type: z.string(), config: z.unknown().optional() })),
    })
    .nullish(),
  comments: list(z.object({ id, threadId: someId, authorId: someId, body: words, quote: words, createdAt: date, editedAt: date, resolvedAt: date, resolvedBy: someId })),
  body: z.custom<JsonNode>((value) => isNode(value) && value.type === "doc").nullish().catch(null),
});
type Manifest = z.infer<typeof manifestSchema>;
export type ArchivedPage = z.infer<typeof pageSchema> & { id: string; parentId: string | null };

export interface Archive extends Omit<Manifest, "pages"> {
  /** In the order of the sidebar, parents before the pages inside them. */
  pages: ArchivedPage[];
  /** Null when the file is not in the zip. */
  sizeOf: (path: string) => number | null;
  openFile: (path: string) => Promise<Readable>;
  close: () => void;
}

const DAMAGED = "Export the workspace again.";

/** Open an export of a whole workspace, as `workspace-export.ts` writes it. */
export async function openArchive(file: string): Promise<Archive> {
  const zip = await openZip(file).catch((error) => {
    throw badRequest(error instanceof NotAZipError ? "This is not a zip file. Choose the file that Mindframe gave you, without unpacking it." : `This zip file is damaged. ${DAMAGED}`);
  });
  try {
    const { entries } = zip;
    const names = [...entries.keys()];
    // Packing the files again often puts them all into one folder.
    const start = names.filter((name) => path.posix.basename(name) === "mindframe.json").sort((a, b) => a.length - b.length)[0];
    if (start === undefined) {
      if (names.some((name) => path.posix.basename(name) === "FORMAT.md")) throw badRequest(`This export is not complete. ${DAMAGED}`);
      throw badRequest("This is not the export of a workspace. In the other Mindframe, use “Export” in the workspace settings. The export of a single page has only Markdown and CSV files, which can be imported as such.");
    }
    const root = start.slice(0, -"mindframe.json".length);
    const read = async (name: string): Promise<unknown> => {
      const entry = entries.get(root + name);
      if (!entry) throw badRequest(`“${name}” is missing from this export. ${DAMAGED}`);
      if (entry.size > MAX_JSON) throw badRequest(`“${name}” in this export is too large to read.`);
      try {
        return JSON.parse((await zip.read(root + name)).toString("utf8"));
      } catch {
        throw badRequest(`“${name}” in this export cannot be read. ${DAMAGED}`);
      }
    };
    const check = <T extends z.ZodType>(schema: T, name: string, value: unknown): z.infer<T> => {
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw badRequest(`“${name}” in this export is not as expected (${parsed.error.issues[0]?.path.join(".")}).`);
      return parsed.data;
    };

    const content = await read("mindframe.json");
    const { format, version } = check(z.object({ format: words, version: z.number() }), "mindframe.json", content);
    if (format !== "mindframe-export") throw badRequest("This is not the export of a workspace.");
    if (version > VERSION) throw badRequest("This export comes from a newer version of Mindframe. Update this one, then import it.");
    const { pages: listed, ...manifest } = check(manifestSchema, "mindframe.json", content);

    const byId = new Map(listed.map((entry) => [entry.id, entry]));
    const byParent = Map.groupBy(byId.values(), ({ parentId }) => (parentId && byId.has(parentId) ? parentId : null));
    const pages: ArchivedPage[] = [];
    const waiting = [...(byParent.get(null) ?? [])].reverse();
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const parentId = next.parentId && byId.has(next.parentId) ? next.parentId : null;
      pages.push({ ...check(pageSchema, `pages/${next.id}.json`, await read(`pages/${next.id}.json`)), id: next.id, parentId });
      waiting.push(...[...(byParent.get(next.id) ?? [])].reverse());
      await breathe();
    }
    // Only pages that are inside each other in a circle are never reached.
    if (pages.length < byId.size) throw badRequest(`The pages in this export have no clear order. ${DAMAGED}`);
    return {
      ...manifest,
      pages,
      sizeOf: (name) => entries.get(root + name)?.size ?? null,
      openFile: (name) => zip.open(root + name),
      close: () => zip.close(),
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}
