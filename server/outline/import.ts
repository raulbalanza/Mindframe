import { inArray } from "drizzle-orm";
import type { Level } from "../../shared/access.ts";
import { EMPTY_DOC, type JsonNode } from "../../shared/editor/json.ts";
import { fromMarkdown } from "../../shared/editor/markdown.ts";
import { keyBetween } from "../../shared/order.ts";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { users } from "../db/index.ts";
import { pageIcon } from "../imports/icons.ts";
import { breathe, checkedBody, count, Losses, names, newId, quoted, writeImport, type ImportChoices, type ImportResult, type Plan, type Progress, type UsedFile } from "../imports/write.ts";
import type { Backup, BackupCollection, BackupDocument } from "./backup.ts";
import { convertDocument, type Lost } from "./convert.ts";

const LEVELS: Record<string, Level> = { read: "view", read_write: "edit", admin: "full" };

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
export async function importBackup(app: Pick<App, "db" | "storage">, actor: Actor, backup: Backup, { private: choice, place }: Omit<ImportChoices, "zone">, progress: Progress): Promise<ImportResult> {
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
  const accounts = new Map(emails.length ? (await app.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, emails))).map((user) => [user.email, user.id]) : []);
  const userFor = (id: string) => accounts.get(people.get(id)?.email ?? "");
  const strangers = new Set<string>();

  // New ids for everything, so that a backup can be imported next to the original or more than once.
  const targets = new Map<string, { id: string; title: string }>();
  let total = 0;
  for (const { collection, documents } of collections) {
    for (const { id, urlId, title } of [{ ...collection, title: collection.name }, ...Object.values(documents)]) {
      const page = { id: newId(), title: title.trim().slice(0, 1000) };
      targets.set(id, page);
      if (urlId) targets.set(urlId, page);
      total++;
    }
  }

  const lost = new Losses<Lost>();
  const attachments = new Map(backup.collections.flatMap((entry) => Object.values(entry.attachments)).map((entry) => [entry.id.toLowerCase(), entry]));
  const used: UsedFile[] = [];
  const damaged: string[] = [];

  const convert = (pageId: string, title: string, source: JsonNode): JsonNode => {
    const here = new Map<string, UsedFile>();
    const miss = (what: Lost, name: string) => lost.add(what, name, title);
    const { body, damaged: isDamaged } = checkedBody(
      () =>
        convertDocument(source, {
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
            if (!here.has(id)) here.set(id, { id: newId(), pageId, source: attachment.key, name: (attachment.name || "file").slice(0, 300), mime: attachment.contentType.slice(0, 200) || "application/octet-stream", size });
            return here.get(id)!;
          },
        }),
      () => {
        const lines: string[] = [];
        const read = (node: JsonNode) => {
          if (node.content?.some((child) => child.type === "text")) lines.push(node.content.map((child) => child.text ?? "").join(""));
          else node.content?.forEach(read);
        };
        read(source);
        return lines;
      },
    );
    if (isDamaged) damaged.push(title || "Untitled");
    else used.push(...here.values());
    return body;
  };

  const plans: Plan[] = [];
  const result: ImportResult = { top: [], pages: 0, files: 0, notes: [] };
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
      updatedBy: null,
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
        updatedBy: null,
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
    result.top.push({ id, title, icon: root.icon, kind: "page", pages: plans.length - before, private: root.access === "private" });
  }
  result.pages = plans.length;
  result.files = used.length;

  await writeImport(app, actor, plans, used, backup.openAttachment, progress);

  const skipped = backup.collections.filter(isSkipped).map(({ collection }) => collection.name);
  if (skipped.length) result.notes.push(`${count(skipped.length, "private collection was", "private collections were")} left out, as you chose: ${quoted(skipped)}.`);
  if (lost.size("file")) result.notes.push(`${count(lost.size("file"), "attachment is", "attachments are")} missing from the backup: ${lost.names("file")}. Used in ${lost.where("file")}.`);
  if (strangers.size) result.notes.push(`These authors have no account here, so their pages show no author: ${names(strangers)}.`);
  if (lost.size("person")) result.notes.push(`Mentions of these people became plain text: ${lost.names("person")}.`);
  if (lost.size("link")) result.notes.push(`${count(lost.size("link"), "link leads", "links lead")} to something that ${skipped.length ? "was left out or is not in the backup" : "is not in the backup"}, and became plain text. Look in ${lost.where("link")}.`);
  if (lost.size("emoji")) result.notes.push(`${count(lost.size("emoji"), "emoji", "emoji")} uploaded to Outline had to be left out. Look in ${lost.where("emoji")}.`);
  if (lost.size("image")) result.notes.push(`Some images had no usable address and were left out. Look in ${lost.where("image")}.`);
  if (lost.size("block")) result.notes.push(`Some content is of a kind Mindframe does not know, and only its text was kept (${lost.names("block")}). Look in ${lost.where("block")}.`);
  if (damaged.length) result.notes.push(`Only the plain text of these pages could be read: ${quoted(damaged)}.`);
  return result;
}
