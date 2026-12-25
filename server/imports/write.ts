import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type { AccessMode, Level } from "../../shared/access.ts";
import type { PropertyConfig, PropertyType, PropertyValue } from "../../shared/database.ts";
import { EMPTY_DOC, linkedPages, plainText, type JsonNode } from "../../shared/editor/json.ts";
import { keyBetween } from "../../shared/order.ts";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { databaseProperties, databaseViews, files, pageContent, pageLinks, pages, type Db } from "../db/index.ts";
import { encodeDoc } from "../docs.ts";
import { removeFiles } from "../lib/storage.ts";
import { lockTree, positionFor } from "../pages.ts";
import { loadSections } from "../sections.ts";

export interface ImportResult {
  /** The pages at the top level, with how many are inside each. */
  top: { id: string; title: string; icon: string | null; kind: "page" | "database"; pages: number; private: boolean }[];
  pages: number;
  files: number;
  /** What did not come over as it was, in words for the person who imports. */
  notes: string[];
}
/** What happens to what was private: kept for the person who imports, opened to the workspace, or left out. */
export const PRIVATE_CHOICES = ["private", "workspace", "skip"] as const;
export type PrivateChoice = (typeof PRIVATE_CHOICES)[number];
export interface ImportChoices {
  private: PrivateChoice;
  /** The section to import into. In the private section, everything is for the person who imports only. */
  place: { access: "workspace" | "private"; sectionId: string | null };
  /** The time zone of the person who imports. */
  zone: string;
}
export type Progress = (phase: "pages" | "files" | "saving", done: number, total: number) => void;

/** A page to add. Parents come before the pages inside them. */
export interface Plan {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  /** Databases have none. */
  body: JsonNode | null;
  access: AccessMode;
  sectionId: string | null;
  workspaceLevel: Level;
  fullWidth: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Pages at the top level get theirs when they are saved. */
  position: string;
  cover?: string | null;
  /** For rows of a database. */
  properties?: Record<string, PropertyValue>;
  /** Makes it a database. */
  columns?: { id: string; name: string; type: PropertyType; config: PropertyConfig }[];
}
/** One entry for each page a file is used on, because files follow the permissions of their page. */
export interface UsedFile {
  id: string;
  pageId: string;
  /** Where it is in the import. */
  source: string;
  name: string;
  mime: string;
  size: number;
}

/** Lets the server do something else in between. */
export const breathe = () => new Promise((resolve) => setImmediate(resolve));
export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const names = (list: Iterable<string>) => {
  const all = [...list];
  return all.length > 8 ? `${all.slice(0, 8).join(", ")} and ${all.length - 8} more` : all.join(", ");
};
export const quoted = (list: Iterable<string>) => names([...new Set(list)].map((title) => `“${title}”`));

/** What got lost, and on which pages. */
export class Losses<Kind extends string> {
  private found = new Map<Kind, Map<string, Set<string>>>();
  add(kind: Kind, name: string, page: string): void {
    if (!this.found.has(kind)) this.found.set(kind, new Map());
    const entries = this.found.get(kind)!;
    if (!entries.has(name)) entries.set(name, new Set());
    entries.get(name)!.add(page || "Untitled");
  }
  size = (kind: Kind) => this.found.get(kind)?.size ?? 0;
  names = (kind: Kind) => names(this.found.get(kind)?.keys() ?? []);
  where = (kind: Kind) => quoted([...(this.found.get(kind)?.values() ?? [])].flatMap((titles) => [...titles]));
}

/** The body as it can be stored, or only its words when something in it cannot. */
export function checkedBody(make: () => JsonNode, words: () => string[]): { body: JsonNode; damaged: boolean } {
  try {
    const body = make();
    encodeDoc(body);
    return { body, damaged: false };
  } catch {
    // Better the plain words than no page, or no import at all.
    const lines = words().filter((line) => line.trim());
    return { body: { type: "doc", content: lines.length ? lines.map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })) : EMPTY_DOC.content }, damaged: true };
  }
}

/** Add all of the pages with their files, or nothing when something goes wrong. */
export async function writeImport({ db, storage }: Pick<App, "db" | "storage">, actor: Actor, plans: Plan[], used: UsedFile[], open: (source: string) => Promise<Readable>, progress: Progress): Promise<void> {
  // Files first. Nothing points to them until the pages are in.
  const stored = new Map<string, { key: string; size: number }>();
  try {
    const waiting = [...new Set(used.map((file) => file.source))];
    const all = waiting.length;
    const work = async () => {
      for (let source = waiting.shift(); source !== undefined; source = waiting.shift()) {
        stored.set(source, await storage.write(await open(source)));
        progress("files", stored.size, all);
      }
    };
    const outcomes = await Promise.allSettled(Array.from({ length: 4 }, work));
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw failed.reason;

    progress("saving", 0, plans.length);
    const contents: (typeof pageContent.$inferInsert)[] = [];
    for (const { id, body } of plans) {
      if (!body) continue;
      contents.push({ pageId: id, state: encodeDoc(body), text: plainText(body) });
      await breathe();
    }
    await db.transaction((tx) => save(tx, actor, plans, contents, used.map((file) => ({ ...file, ...stored.get(file.source)! }))));
  } catch (error) {
    await removeFiles(storage, [...stored.values()].map((file) => file.key));
    throw error;
  }
}

async function save(tx: Db, actor: Actor, plans: Plan[], contents: (typeof pageContent.$inferInsert)[], attached: (UsedFile & { key: string })[]): Promise<void> {
  await lockTree(tx);
  let position = await positionFor(tx, null);
  // Somebody may have deleted the chosen section during the import. Then they go to the first one.
  const open = new Set((await loadSections(tx)).map((section) => section.id));
  const inserts = plans.map(({ body: _body, columns, ...plan }) => {
    const row = { ...plan, kind: columns ? ("database" as const) : ("page" as const), ownerId: actor.id, sectionId: plan.sectionId && open.has(plan.sectionId) ? plan.sectionId : null };
    if (!plan.parentId) {
      row.position = position;
      position = keyBetween(position, null);
    }
    return row;
  });
  const inBatches = async <T>(rows: T[], size: number, insert: (batch: T[]) => Promise<unknown>) => {
    for (let index = 0; index < rows.length; index += size) await insert(rows.slice(index, index + size));
  };
  await inBatches(inserts, 500, (batch) => tx.insert(pages).values(batch));
  await inBatches(contents, 50, (batch) => tx.insert(pageContent).values(batch));
  const databases = plans.filter((plan) => plan.columns);
  const columns = databases.flatMap((plan) => {
    let last: string | null = null;
    return plan.columns!.map((column) => ({ ...column, databaseId: plan.id, position: (last = keyBetween(last, null)) }));
  });
  await inBatches(columns, 500, (batch) => tx.insert(databaseProperties).values(batch));
  await inBatches(databases, 500, (batch) => tx.insert(databaseViews).values(batch.map((plan) => ({ databaseId: plan.id, name: "Table", type: "table" as const, position: keyBetween(null, null) }))));
  const known = new Set(plans.map((plan) => plan.id));
  const links = plans.flatMap(({ id, body }) => (body ? linkedPages(body) : []).filter((target) => target !== id && known.has(target)).map((target) => ({ sourceId: id, targetId: target })));
  await inBatches(links, 1000, (batch) => tx.insert(pageLinks).values(batch));
  await inBatches(attached, 500, (batch) =>
    tx.insert(files).values(batch.map(({ id, pageId, name, mime, size, key }) => ({ id, pageId, name, mime, size, storageKey: key, createdBy: actor.id }))),
  );
}

export const newId = () => randomUUID() as string;
