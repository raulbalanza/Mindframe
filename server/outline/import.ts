import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { AccessMode, Level } from "../../shared/access.ts";
import { EMPTY_DOC, linkedPages, plainText, type JsonNode } from "../../shared/editor/json.ts";
import { fromMarkdown } from "../../shared/editor/markdown.ts";
import { keyBetween } from "../../shared/order.ts";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { files, pageContent, pageLinks, pages, users, type Db } from "../db/index.ts";
import { encodeDoc } from "../docs.ts";
import { removeFiles } from "../lib/storage.ts";
import { lockTree, positionFor } from "../pages.ts";
import { loadSections } from "../sections.ts";
import type { Backup, BackupCollection, BackupDocument } from "./backup.ts";
import { convertDocument, type Lost } from "./convert.ts";
import { pageIcon } from "./icons.ts";

export interface ImportResult {
  collections: { id: string; title: string; icon: string | null; pages: number; private: boolean }[];
  pages: number;
  files: number;
  /** What did not come over as it was, in words for the person who imports. */
  notes: string[];
}
/** What happens to private collections: kept for the person who imports, opened to the workspace, or left out. */
export const PRIVATE_CHOICES = ["private", "workspace", "skip"] as const;
export type PrivateChoice = (typeof PRIVATE_CHOICES)[number];
export interface ImportChoices {
  private: PrivateChoice;
  /** The section for the collections. In the private section, all of them are for the person who imports only. */
  place: { access: "workspace" | "private"; sectionId: string | null };
}
export type Progress = (phase: "pages" | "files" | "saving", done: number, total: number) => void;

interface Plan {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  body: JsonNode;
  access: AccessMode;
  sectionId: string | null;
  workspaceLevel: Level;
  fullWidth: boolean;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  position: string;
}

const LEVELS: Record<string, Level> = { read: "view", read_write: "edit", admin: "full" };
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const breathe = () => new Promise((resolve) => setImmediate(resolve));

/** The documents of a collection in reading order, parents first, each with its new place. */
function* inOrder({ collection, documents }: BackupCollection): Generator<{ document: BackupDocument; parentId: string | null }> {
  type Node = NonNullable<typeof collection.documentStructure>[number];
  const seen = new Set<string>();
  const sorted = (nodes: Node[]): Node[] => {
    if (collection.sort?.field !== "title") return nodes;
    const direction = collection.sort.direction === "desc" ? -1 : 1;
    const title = (node: Node) => documents[node.id]?.title ?? "";
    return [...nodes].sort((a, b) => direction * title(a).localeCompare(title(b), undefined, { numeric: true }));
  };
  function* visit(nodes: Node[], parentId: string | null): Generator<{ document: BackupDocument; parentId: string | null }> {
    for (const node of sorted(nodes)) {
      const document = documents[node.id];
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (document) yield { document, parentId };
      // The children of a document that is not there move up.
      yield* visit(node.children ?? [], document ? document.id : parentId);
    }
  }
  yield* visit(collection.documentStructure ?? [], null);
  // Whatever the outline of the collection does not mention, so that nothing is left out silently.
  const rest = Object.values(documents).filter((document) => !seen.has(document.id));
  const byParent = Map.groupBy(rest, (document) => document.parentDocumentId ?? null);
  function* below(document: BackupDocument, parentId: string | null): Generator<{ document: BackupDocument; parentId: string | null }> {
    if (seen.has(document.id)) return;
    seen.add(document.id);
    yield { document, parentId };
    for (const child of byParent.get(document.id) ?? []) yield* below(child, document.id);
  }
  const waiting = new Set(rest.map((document) => document.id));
  for (const document of rest) {
    const parent = document.parentDocumentId;
    if (!parent || !waiting.has(parent)) yield* below(document, parent && documents[parent] ? parent : null);
  }
  for (const document of rest) yield* below(document, null);
}

/** Add everything in a backup to the workspace, or nothing when something goes wrong. */
export async function importBackup(app: Pick<App, "db" | "storage">, actor: Actor, backup: Backup, { private: choice, place }: ImportChoices, progress: Progress = () => {}): Promise<ImportResult> {
  const { db, storage } = app;
  const isSkipped = ({ collection }: BackupCollection) => choice === "skip" && !collection.permission;
  const collections = backup.collections.filter((entry) => !isSkipped(entry));

  // People are the same when their email address is.
  const people = new Map<string, { name: string; email: string }>();
  for (const { documents } of backup.collections) {
    for (const { createdById, createdByName, createdByEmail } of Object.values(documents)) {
      if (createdById) people.set(createdById, { name: createdByName, email: createdByEmail.toLowerCase() });
    }
  }
  const emails = [...new Set([...people.values()].map((person) => person.email).filter(Boolean))];
  const accounts = new Map(emails.length ? (await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, emails))).map((user) => [user.email, user.id]) : []);
  const userFor = (id: string) => accounts.get(people.get(id)?.email ?? "");
  const strangers = new Set<string>();

  // New ids for everything, so that a backup can be imported next to the original or more than once.
  const targets = new Map<string, { id: string; title: string }>();
  let total = 0;
  for (const { collection, documents } of collections) {
    for (const { id, urlId, title } of [{ ...collection, title: collection.name }, ...Object.values(documents)]) {
      const page = { id: randomUUID() as string, title: title.trim().slice(0, 1000) };
      targets.set(id, page);
      if (urlId) targets.set(urlId, page);
      total++;
    }
  }

  const lost: Record<Lost, Map<string, Set<string>>> = { file: new Map(), link: new Map(), person: new Map(), emoji: new Map(), image: new Map(), block: new Map() };
  const attachments = new Map(backup.collections.flatMap((entry) => Object.values(entry.attachments)).map((entry) => [entry.id.toLowerCase(), entry]));
  /** One entry for each page an attachment is used on, because files follow the permissions of their page. */
  const used: { id: string; pageId: string; attachment: string; name: string; mime: string; size: number }[] = [];
  const damaged: string[] = [];

  const convert = (pageId: string, title: string, body: JsonNode): JsonNode => {
    const here = new Map<string, (typeof used)[number]>();
    const miss = (what: Lost, name: string) => {
      if (!lost[what].has(name)) lost[what].set(name, new Set());
      lost[what].get(name)!.add(title || "Untitled");
    };
    try {
      const result = convertDocument(body, {
        page: (id) => targets.get(id),
        user: userFor,
        lost: miss,
        file: (id) => {
          const attachment = attachments.get(id);
          const size = attachment ? backup.attachmentSize(attachment.key, attachment.size) : null;
          if (!attachment || size === null) {
            miss("file", attachment?.name || "a file whose name is unknown");
            return undefined;
          }
          if (!here.has(id)) {
            const file = { id: randomUUID() as string, pageId, attachment: id, name: (attachment.name || "file").slice(0, 300), mime: attachment.contentType.slice(0, 200) || "application/octet-stream", size };
            here.set(id, file);
          }
          return here.get(id)!;
        },
      });
      encodeDoc(result);
      used.push(...here.values());
      return result;
    } catch {
      // Better the plain words than no page, or no import at all.
      damaged.push(title || "Untitled");
      const lines: string[] = [];
      const read = (node: JsonNode) => {
        if (node.content?.some((child) => child.type === "text")) lines.push(node.content.map((child) => child.text ?? "").join(""));
        else node.content?.forEach(read);
      };
      read(body);
      return { type: "doc", content: lines.length ? lines.map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })) : EMPTY_DOC.content };
    }
  };

  const plans: Plan[] = [];
  const result: ImportResult = { collections: [], pages: 0, files: 0, notes: [] };
  const now = new Date();
  for (const entry of collections) {
    const { collection } = entry;
    const { id, title } = targets.get(collection.id)!;
    const source = collection.data ?? (collection.description ? null : EMPTY_DOC);
    const intro = source ? convert(id, title, source) : fromMarkdown(collection.description);
    const top: JsonNode[] = [];
    const last = new Map<string, string>();
    const root: Plan = {
      id,
      parentId: null,
      title,
      icon: pageIcon(collection.icon),
      body: intro,
      // Without a permission only invited people could open the collection. Who that was is not in the backup.
      access: place.access === "workspace" && (collection.permission || choice === "workspace") ? "workspace" : "private",
      sectionId: null,
      workspaceLevel: LEVELS[collection.permission ?? ""] ?? "edit",
      fullWidth: false,
      createdBy: actor.id,
      createdAt: collection.createdAt ?? now,
      updatedAt: collection.updatedAt ?? now,
      position: "",
    };
    if (root.access === "workspace") root.sectionId = place.sectionId;
    plans.push(root);
    const before = plans.length;
    for (const { document, parentId } of inOrder(entry)) {
      const page = targets.get(document.id)!;
      const parent = parentId ? targets.get(parentId)!.id : id;
      if (parent === id) top.push({ type: "subpage", attrs: { pageid: page.id } });
      const position = keyBetween(last.get(parent), null);
      last.set(parent, position);
      const createdBy = userFor(document.createdById) ?? null;
      if (!createdBy && document.createdByName) strangers.add(document.createdByName);
      plans.push({
        id: page.id,
        parentId: parent,
        title: page.title,
        icon: pageIcon(document.icon || document.emoji),
        body: convert(page.id, page.title, document.data ?? EMPTY_DOC),
        access: "inherit",
        sectionId: null,
        workspaceLevel: "full",
        fullWidth: document.fullWidth ?? false,
        createdBy,
        createdAt: document.createdAt ?? now,
        updatedAt: document.updatedAt ?? now,
        position,
      });
      progress("pages", plans.length, total);
      await breathe();
    }
    // Outline lists the documents below the description of a collection.
    const lines = (intro.content ?? []).filter((node, index, all) => index < all.length - 1 || node.type !== "paragraph" || node.content?.length);
    root.body = { type: "doc", content: [...lines, ...top, { type: "paragraph" }] };
    result.collections.push({ id, title, icon: root.icon, pages: plans.length - before, private: root.access === "private" });
  }
  result.pages = plans.length;
  result.files = used.length;

  // Files first. Nothing points to them until the pages are in.
  const stored = new Map<string, { key: string; size: number }>();
  try {
    const waiting = [...new Set(used.map((file) => file.attachment))];
    const all = waiting.length;
    const work = async () => {
      for (let id = waiting.shift(); id; id = waiting.shift()) {
        stored.set(id, await storage.write(await backup.openAttachment(attachments.get(id)!.key)));
        progress("files", stored.size, all);
      }
    };
    const outcomes = await Promise.allSettled(Array.from({ length: 4 }, work));
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw failed.reason;

    progress("saving", 0, plans.length);
    const contents: (typeof pageContent.$inferInsert)[] = [];
    for (const { id, body } of plans) {
      contents.push({ pageId: id, state: encodeDoc(body), text: plainText(body) });
      await breathe();
    }
    await db.transaction((tx) => save(tx, actor, plans, contents, used.map((file) => ({ ...file, ...stored.get(file.attachment)! }))));
  } catch (error) {
    await removeFiles(storage, [...stored.values()].map((file) => file.key));
    throw error;
  }

  const names = (list: Iterable<string>) => {
    const all = [...list];
    return all.length > 8 ? `${all.slice(0, 8).join(", ")} and ${all.length - 8} more` : all.join(", ");
  };
  const where = (entries: Map<string, Set<string>>) => names(new Set([...entries.values()].flatMap((titles) => [...titles].map((title) => `“${title}”`))));
  const skipped = backup.collections.filter(isSkipped).map(({ collection }) => `“${collection.name}”`);
  if (skipped.length) result.notes.push(`${count(skipped.length, "private collection was", "private collections were")} left out, as you chose: ${names(skipped)}.`);
  if (lost.file.size) result.notes.push(`${count(lost.file.size, "attachment is", "attachments are")} missing from the backup: ${names(lost.file.keys())}. Used in ${where(lost.file)}.`);
  if (strangers.size) result.notes.push(`These authors have no account here, so their pages show no author: ${names(strangers)}.`);
  if (lost.person.size) result.notes.push(`Mentions of these people became plain text: ${names(lost.person.keys())}.`);
  if (lost.link.size) result.notes.push(`${count(lost.link.size, "link leads", "links lead")} to something that ${skipped.length ? "was left out or is not in the backup" : "is not in the backup"}, and became plain text. Look in ${where(lost.link)}.`);
  if (lost.emoji.size) result.notes.push(`${count(lost.emoji.size, "emoji", "emoji")} uploaded to Outline had to be left out. Look in ${where(lost.emoji)}.`);
  if (lost.image.size) result.notes.push(`Some images had no usable address and were left out. Look in ${where(lost.image)}.`);
  if (lost.block.size) result.notes.push(`Some content is of a kind Mindframe does not know, and only its text was kept (${names(lost.block.keys())}). Look in ${where(lost.block)}.`);
  if (damaged.length) result.notes.push(`Only the plain text of these pages could be read: ${names(damaged.map((title) => `“${title}”`))}.`);
  return result;
}

async function save(
  tx: Db,
  actor: Actor,
  plans: Plan[],
  contents: (typeof pageContent.$inferInsert)[],
  attached: { id: string; pageId: string; name: string; mime: string; size: number; key: string; attachment: string }[],
): Promise<void> {
  await lockTree(tx);
  let position = await positionFor(tx, null);
  // Somebody may have deleted the chosen section during the import. Then they go to the first one.
  const open = new Set((await loadSections(tx)).map((section) => section.id));
  const inserts = plans.map(({ body: _body, ...plan }) => {
    const row = { ...plan, ownerId: actor.id, updatedBy: null, sectionId: plan.sectionId && open.has(plan.sectionId) ? plan.sectionId : null };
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
  const known = new Set(plans.map((plan) => plan.id));
  const links = plans.flatMap(({ id, body }) => linkedPages(body).filter((target) => target !== id && known.has(target)).map((target) => ({ sourceId: id, targetId: target })));
  await inBatches(links, 1000, (batch) => tx.insert(pageLinks).values(batch));
  await inBatches(attached, 500, (batch) =>
    tx.insert(files).values(batch.map(({ id, pageId, name, mime, size, key }) => ({ id, pageId, name, mime, size, storageKey: key, createdBy: actor.id }))),
  );
}
