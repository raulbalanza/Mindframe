import path from "node:path";
import type { Readable } from "node:stream";
import yauzl from "yauzl";
import { z } from "zod";
import type { JsonNode } from "../../shared/editor/json.ts";
import { badRequest } from "../lib/errors.ts";

const MAX_JSON = 400 * 1024 * 1024;

const date = z.string().nullish().transform((value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null));
const words = z.string().nullish().transform((value) => value ?? "");
const body = z.custom<JsonNode>((value) => typeof value === "object" && value !== null && (value as JsonNode).type === "doc").nullish().catch(null);

interface TreeNode {
  id: string;
  children?: TreeNode[] | null;
}
const treeNode: z.ZodType<TreeNode> = z.lazy(() => z.object({ id: z.string(), children: z.array(treeNode).nullish() }));

const documentSchema = z.object({
  id: z.string(),
  urlId: words,
  title: words,
  icon: words,
  /** The name of the icon field in old exports. */
  emoji: words,
  data: body,
  createdById: words,
  createdByName: words,
  createdByEmail: words,
  createdAt: date,
  updatedAt: date,
  fullWidth: z.boolean().nullish(),
  parentDocumentId: z.string().nullish(),
});
const collectionSchema = z.object({
  collection: z.object({
    id: z.string(),
    urlId: words,
    name: words,
    icon: words,
    data: body,
    description: words,
    permission: z.string().nullish(),
    index: words,
    sort: z.object({ field: z.string(), direction: z.string() }).nullish().catch(null),
    createdAt: date,
    updatedAt: date,
    documentStructure: z.array(treeNode).nullish(),
  }),
  documents: z.record(z.string(), documentSchema),
  attachments: z
    .record(z.string(), z.object({ id: z.string(), name: words, contentType: words, size: z.coerce.number().catch(0), key: z.string() }))
    .nullish()
    .transform((value) => value ?? {}),
});
export type BackupCollection = z.infer<typeof collectionSchema>;
export type BackupDocument = z.infer<typeof documentSchema>;

export interface Backup {
  collections: BackupCollection[];
  /** The size of an attachment, or null when its contents are not in the backup. */
  attachmentSize: (key: string, expected: number) => number | null;
  openAttachment: (key: string) => Promise<Readable>;
  close: () => void;
}

const openZip = (file: string) =>
  new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) => (error ? reject(error) : resolve(zip!))),
  );
const listEntries = (zip: yauzl.ZipFile) =>
  new Promise<Map<string, yauzl.Entry>>((resolve, reject) => {
    const entries = new Map<string, yauzl.Entry>();
    zip.on("entry", (entry: yauzl.Entry) => {
      if (!entry.fileName.endsWith("/") && !entry.fileName.startsWith("__MACOSX/")) entries.set(entry.fileName, entry);
      zip.readEntry();
    });
    zip.on("end", () => resolve(entries));
    zip.on("error", reject);
    zip.readEntry();
  });

/** Open a JSON export of Outline: one JSON file for each collection, and the attachments next to them. */
export async function openBackup(file: string): Promise<Backup> {
  let zip: yauzl.ZipFile;
  try {
    zip = await openZip(file);
  } catch {
    throw badRequest("This is not a zip file. Choose the file that Outline gave you, without unpacking it.");
  }
  const open = (entry: yauzl.Entry) =>
    new Promise<Readable>((resolve, reject) => zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream!))));
  try {
    const entries = await listEntries(zip).catch(() => {
      throw badRequest("This zip file is damaged. Download the export from Outline again.");
    });
    const names = [...entries.keys()];
    // Packing the files again often puts them all into one folder.
    const metadata = names.find((name) => path.posix.basename(name) === "metadata.json");
    const root = metadata ? metadata.slice(0, -"metadata.json".length) : "";
    const collections: BackupCollection[] = [];
    for (const name of names) {
      const inner = name.slice(root.length);
      if (!name.startsWith(root) || inner.includes("/") || !inner.endsWith(".json") || inner === "metadata.json") continue;
      const entry = entries.get(name)!;
      if (entry.uncompressedSize > MAX_JSON) throw badRequest(`“${inner}” in this backup is too large to read.`);
      const chunks: Buffer[] = [];
      let content: unknown;
      try {
        for await (const chunk of await open(entry)) chunks.push(chunk as Buffer);
        content = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw badRequest(`“${inner}” in this backup cannot be read. Download the export from Outline again.`);
      }
      const parsed = collectionSchema.safeParse(content);
      if (!parsed.success) throw badRequest(`“${inner}” does not look like a collection from Outline (${parsed.error.issues[0]?.path.join(".")}).`);
      collections.push(parsed.data);
    }
    if (!collections.length) {
      throw badRequest(
        names.some((name) => /\.(md|markdown|html)$/i.test(name))
          ? "This export has Markdown or HTML pages in it. Export again from Outline and choose JSON as the format."
          : "There are no collections in this file. Export from Outline again and choose JSON as the format.",
      );
    }
    collections.sort(({ collection: a }, { collection: b }) => (a.index === b.index ? a.name.localeCompare(b.name) : a.index < b.index ? -1 : 1));
    return {
      collections,
      attachmentSize: (key, expected) => {
        const entry = entries.get(root + key);
        // Outline writes an empty file when it could not find the attachment itself.
        return entry && (entry.uncompressedSize > 0 || expected === 0) ? entry.uncompressedSize : null;
      },
      openAttachment: (key) => open(entries.get(root + key)!),
      close: () => zip.close(),
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}
