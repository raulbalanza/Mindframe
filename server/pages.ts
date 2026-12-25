import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { atLeast, type AccessMode } from "../shared/access.ts";
import { DEFAULT_STATUS_OPTIONS, type PropertyConfig, type PropertyType, type PropertyValue, type ViewConfig, type ViewType } from "../shared/database.ts";
import type { JsonNode } from "../shared/editor/json.ts";
import { byPosition, keyBetween } from "../shared/order.ts";
import { descendantIds, levelsFor, loadAncestry, requirePage, type Actor, type PageRow } from "./access.ts";
import { databaseProperties, databaseViews, files, pageContent, pageGrants, pages, type Db } from "./db/index.ts";
import { decodeDoc, writeInitial } from "./docs.ts";
import { getWorkspace } from "./auth/accounts.ts";
import { badRequest } from "./lib/errors.ts";

/** Also those in the trash and the archive, so that no other page has taken their position when they return. */
const siblingsOf = (parentId: string | null) => (parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId));

/** Changes to the page tree run one at a time, so two moves cannot create a loop. */
export const lockTree = (tx: Db) => tx.execute(sql`select pg_advisory_xact_lock(7301)`);

/** A position after `afterId`; first when null, last when undefined. */
export async function positionFor(db: Db, parentId: string | null, afterId?: string | null, movingId?: string): Promise<string> {
  const siblings = (await db.select({ id: pages.id, position: pages.position }).from(pages).where(siblingsOf(parentId)))
    .filter((page) => page.id !== movingId)
    .sort(byPosition);
  if (afterId === undefined) return keyBetween(siblings.at(-1)?.position, null);
  const index = afterId === null ? -1 : siblings.findIndex((page) => page.id === afterId);
  return keyBetween(siblings[index]?.position, siblings[index + 1]?.position);
}

const NO_PRIVATE_SPACE = "Private pages are turned off in this workspace.";

export const hasPrivateSpace = async (db: Db): Promise<boolean> => (await getWorkspace(db))?.privateSpace ?? true;

/** Where a new page at the top level goes. Without a wish that is the private space, if there is one. */
export async function sectionFor(db: Db, actor: Actor, wish?: "workspace" | "private"): Promise<"workspace" | "private"> {
  const allowed = await hasPrivateSpace(db);
  if (wish === "private" && !allowed) throw badRequest(NO_PRIVATE_SPACE);
  const section = wish ?? (allowed ? "private" : "workspace");
  if (section === "workspace" && actor.role === "guest") {
    throw badRequest(wish ? "Guests cannot add pages to the workspace." : "Open a page that was shared with you, and add your page there.");
  }
  return section;
}

/** Refuse to make a page private at the top level when there is no private space. One that is there already may stay. */
export async function requirePrivateSpace(db: Db, page: Pick<PageRow, "parentId" | "access">): Promise<void> {
  if (page.parentId === null && page.access === "private") return;
  if (!(await hasPrivateSpace(db))) throw badRequest(NO_PRIVATE_SPACE);
}

export interface NewPage {
  id?: string;
  parentId?: string | null;
  kind?: "page" | "database";
  title?: string;
  icon?: string | null;
  cover?: string | null;
  access?: AccessMode;
  properties?: Record<string, PropertyValue>;
  body?: JsonNode;
  isTemplate?: boolean;
  afterId?: string | null;
}

export async function createPage(db: Db, actor: Actor, input: NewPage): Promise<PageRow> {
  const parentId = input.parentId ?? null;
  const [page] = await db
    .insert(pages)
    .values({
      id: input.id,
      parentId,
      kind: input.kind ?? "page",
      title: input.title ?? "",
      icon: input.icon,
      cover: input.cover,
      properties: input.properties ?? {},
      isTemplate: input.isTemplate ?? false,
      access: parentId ? "inherit" : (input.access ?? "private"),
      position: await positionFor(db, parentId, input.afterId),
      ownerId: actor.id,
      createdBy: actor.id,
      updatedBy: actor.id,
    })
    .returning();
  if (input.body) await writeInitial(db, page!.id, input.body);
  return page!;
}

export interface NewProperty {
  id?: string;
  name: string;
  type: PropertyType;
  config?: PropertyConfig;
}
export interface NewView {
  name: string;
  type: ViewType;
  config?: ViewConfig;
}

export async function defineDatabase(db: Db, databaseId: string, properties: NewProperty[], views: NewView[]): Promise<void> {
  let position = keyBetween(null, null);
  const next = () => (position = keyBetween(position, null));
  if (properties.length) {
    await db.insert(databaseProperties).values(
      properties.map((property) => ({ ...property, id: property.id ?? randomUUID(), config: property.config ?? {}, databaseId, position: next() })),
    );
  }
  await db.insert(databaseViews).values(views.map((view) => ({ ...view, config: view.config ?? {}, databaseId, position: next() })));
}

export const DEFAULT_DATABASE = {
  properties: [
    { name: "Status", type: "status", config: { options: DEFAULT_STATUS_OPTIONS } },
    { name: "Date", type: "date" },
  ] satisfies NewProperty[],
  views: [{ name: "Table", type: "table" }] satisfies NewView[],
};

export async function loadDatabase(db: Db, databaseId: string) {
  const [properties, views] = await Promise.all([
    db.select().from(databaseProperties).where(eq(databaseProperties.databaseId, databaseId)),
    db.select().from(databaseViews).where(eq(databaseViews.databaseId, databaseId)),
  ]);
  return { properties: properties.sort(byPosition), views: views.sort(byPosition) };
}

/**
 * Copy a page with everything below it that the person can open. Ids inside
 * bodies, property values and views are rewritten to point at the copies.
 */
export async function duplicatePage(
  db: Db,
  actor: Actor,
  source: PageRow,
  target: { parentId: string | null; access?: AccessMode; isTemplate?: boolean; title?: string; afterId?: string | null },
): Promise<PageRow> {
  const below = await descendantIds(db, source.id);
  const levels = await levelsFor(db, actor, below);
  const candidates = below.length
    ? await db.select().from(pages).where(and(inArray(pages.id, below), isNull(pages.trashedAt), isNull(pages.archivedAt))).orderBy(asc(pages.createdAt))
    : [];
  const byParent = Map.groupBy(
    candidates.filter((page) => levels.has(page.id)),
    (page) => page.parentId!,
  );
  // Parents before children, leaving out anything under a page we skip.
  const ordered: PageRow[] = [source];
  for (let index = 0; index < ordered.length; index++) ordered.push(...(byParent.get(ordered[index]!.id) ?? []));
  if (ordered.length > 5_000) throw badRequest("That is too much to copy at once. Copy the pages below it one by one.");

  const oldIds = ordered.map((page) => page.id);
  const databases = ordered.filter((page) => page.kind === "database").map((page) => page.id);
  const [properties, views, attachments, contents] = await Promise.all([
    databases.length ? db.select().from(databaseProperties).where(inArray(databaseProperties.databaseId, databases)) : [],
    databases.length ? db.select().from(databaseViews).where(inArray(databaseViews.databaseId, databases)) : [],
    db.select().from(files).where(inArray(files.pageId, oldIds)),
    db.select().from(pageContent).where(inArray(pageContent.pageId, oldIds)),
  ]);
  const ids = new Map([...oldIds, ...properties.map((p) => p.id), ...attachments.map((f) => f.id)].map((id) => [id, randomUUID() as string]));
  const remap = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? id)) as T;

  return db.transaction(async (tx) => {
    let root!: PageRow;
    for (const page of ordered) {
      const isRoot = page.id === source.id;
      const [copy] = await tx
        .insert(pages)
        .values({
          id: ids.get(page.id)!,
          parentId: isRoot ? target.parentId : ids.get(page.parentId!)!,
          kind: page.kind,
          title: isRoot ? (target.title ?? page.title) : page.title,
          icon: page.icon,
          cover: page.cover && remap(page.cover),
          fullWidth: page.fullWidth,
          smallText: page.smallText,
          properties: remap(page.properties),
          isTemplate: isRoot ? (target.isTemplate ?? false) : false,
          access: isRoot ? (target.parentId ? "inherit" : (target.access ?? "private")) : page.access === "private" ? "private" : "inherit",
          position: isRoot ? await positionFor(tx, target.parentId, target.afterId) : page.position,
          ownerId: actor.id,
          createdBy: actor.id,
          updatedBy: actor.id,
        })
        .returning();
      if (isRoot) root = copy!;
    }
    if (properties.length) {
      await tx.insert(databaseProperties).values(
        properties.map((p) => ({ ...p, id: ids.get(p.id)!, databaseId: ids.get(p.databaseId)!, config: remap(p.config) })),
      );
    }
    if (views.length) {
      await tx.insert(databaseViews).values(
        views.map((v) => ({ ...v, id: randomUUID(), databaseId: ids.get(v.databaseId)!, config: remap(v.config) })),
      );
    }
    if (attachments.length) {
      await tx.insert(files).values(
        attachments.map((f) => ({ ...f, id: ids.get(f.id)!, pageId: ids.get(f.pageId!)!, createdBy: actor.id, createdAt: new Date() })),
      );
    }
    for (const content of contents) await writeInitial(tx, ids.get(content.pageId)!, remap(decodeDoc(content.state)));
    return root;
  });
}

export async function movePage(
  db: Db,
  actor: Actor,
  input: { id: string; parentId: string | null; section?: "workspace" | "private"; afterId?: string | null },
): Promise<PageRow> {
  return db.transaction(async (tx) => {
    await lockTree(tx);
    const page = await requirePage(tx, actor, input.id, "edit");
    if (input.parentId === input.id) throw badRequest("A page cannot be moved inside itself.");
    if (input.parentId) {
      await requirePage(tx, actor, input.parentId, "edit");
      if ((await descendantIds(tx, input.id)).includes(input.parentId)) throw badRequest("A page cannot be moved inside itself.");
    }
    const changesPlace = page.parentId !== input.parentId;
    const change: Partial<typeof pages.$inferInsert> = {
      position: await positionFor(tx, input.parentId, input.afterId, input.id),
      parentId: input.parentId,
    };
    if (input.parentId) {
      // A page that was restricted on purpose stays restricted when it moves.
      if (changesPlace && !(page.parentId && page.access === "private")) change.access = "inherit";
    } else {
      const access = input.section ?? (page.access === "workspace" ? "workspace" : "private");
      if (access === "private") await requirePrivateSpace(tx, page);
      if (access !== page.access || changesPlace) {
        // This changes who can see the page, which is more than editing it.
        if (!atLeast(page.level, "full")) throw badRequest("You need full access to move this page there.");
        if (access === "workspace" && actor.role === "guest") throw badRequest("Guests cannot add pages to the workspace.");
        Object.assign(change, await claim(tx, actor, page, access));
      }
    }
    const [moved] = await tx.update(pages).set(change).where(eq(pages.id, input.id)).returning();
    return moved!;
  });
}

/** Making a page private hands it to whoever does so; the previous owner keeps full access. */
export async function claim(db: Db, actor: Actor, page: PageRow, access: AccessMode): Promise<Partial<typeof pages.$inferInsert>> {
  if (access !== "private" || page.ownerId === actor.id) return { access };
  if (page.ownerId) {
    await db
      .insert(pageGrants)
      .values({ pageId: page.id, userId: page.ownerId, level: "full" })
      .onConflictDoUpdate({ target: [pageGrants.pageId, pageGrants.userId], set: { level: "full" } });
  }
  return { access, ownerId: actor.id };
}

export async function trashPage(db: Db, actor: Actor, id: string): Promise<string[]> {
  const ids = [id, ...(await descendantIds(db, id))];
  await db
    .update(pages)
    .set({ trashedAt: new Date(), trashedBy: actor.id, trashRootId: id })
    .where(and(inArray(pages.id, ids), isNull(pages.trashedAt)));
  return ids;
}

export async function restorePage(db: Db, actor: Actor, page: PageRow): Promise<void> {
  await db.transaction(async (tx) => {
    await lockTree(tx);
    await tx
      .update(pages)
      .set({ trashedAt: null, trashedBy: null, trashRootId: null })
      .where(eq(pages.trashRootId, page.id));
    if (!page.parentId) return;
    const [parent] = await tx.select().from(pages).where(eq(pages.id, page.parentId));
    if (parent && !parent.trashedAt) return;
    // What was archived together with a page above it no longer belongs to that.
    const ids = [page.id, ...(await descendantIds(tx, page.id))];
    await tx
      .update(pages)
      .set({ archivedAt: null, archivedBy: null, archiveRootId: null })
      .where(and(inArray(pages.id, ids), notInArray(pages.archiveRootId, ids)));
    // The place it came from is gone, so it returns to the person's own pages, even when private
    // pages are turned off: anywhere else, more people might see it than before.
    await tx
      .update(pages)
      .set({ parentId: null, access: "private", ownerId: actor.id, position: await positionFor(tx, null) })
      .where(eq(pages.id, page.id));
  });
}

/** Archive a page with everything below it. What was archived before keeps its own entry in the archive. */
export async function archivePage(db: Db, actor: Actor, id: string): Promise<string[]> {
  return db.transaction(async (tx) => {
    await lockTree(tx);
    const ids = [id, ...(await descendantIds(tx, id))];
    await tx
      .update(pages)
      .set({ archivedAt: new Date(), archivedBy: actor.id, archiveRootId: id })
      .where(and(inArray(pages.id, ids), isNull(pages.archivedAt)));
    return ids;
  });
}

/** The outermost archived page above. It has to be restored before this one, because a page always returns to its place. */
export async function archivedAbove(db: Db, page: PageRow): Promise<PageRow | null> {
  const above = page.archiveRootId === page.id ? page.parentId : page.archiveRootId;
  if (!above) return null;
  const [found] = await db.select().from(pages).where(eq(pages.id, above));
  if (!found?.archivedAt) return null;
  return (await archivedAbove(db, found)) ?? found;
}

export async function unarchivePage(db: Db, page: PageRow): Promise<string[]> {
  return db.transaction(async (tx) => {
    await lockTree(tx);
    if (page.archiveRootId !== page.id) throw badRequest("Restore the page this one was archived with.");
    const above = await archivedAbove(tx, page);
    if (above) throw badRequest("The page above this one is archived too. Restore that one first.");
    const back = await tx
      .update(pages)
      .set({ archivedAt: null, archivedBy: null, archiveRootId: null })
      .where(eq(pages.archiveRootId, page.id))
      .returning({ id: pages.id });
    return back.map((row) => row.id);
  });
}

export interface ArchiveNode {
  id: string;
  parentId: string | null;
  kind: "page" | "database";
  title: string;
  icon: string | null;
  position: string;
  archivedAt: Date | null;
  archivedBy: string | null;
  /** Not archived itself. Only here to keep the place of the pages below it. */
  placeholder: boolean;
  canRestore: boolean;
}

/**
 * The archive as this person sees it. With `hierarchy`, the pages above an archived one are listed too, as
 * placeholders. They are made up from the pages as they are now, so there are no copies that could get outdated.
 */
export async function loadArchive(db: Db, actor: Actor, hierarchy: boolean): Promise<ArchiveNode[]> {
  const columns = {
    id: pages.id, parentId: pages.parentId, kind: pages.kind, title: pages.title, icon: pages.icon, position: pages.position, access: pages.access,
    archivedAt: pages.archivedAt, archivedBy: pages.archivedBy, archiveRootId: pages.archiveRootId,
  };
  const found = await db.select(columns).from(pages).where(and(isNotNull(pages.archivedAt), isNull(pages.trashedAt)));
  const archived = new Map(found.map((page) => [page.id, page]));
  // As in the sidebar, the rows of a database are part of it. One that was archived by itself has an entry.
  const isInDatabase = (page: (typeof found)[number]): boolean => {
    if (page.archiveRootId === page.id) return false;
    const parent = archived.get(page.parentId ?? "");
    return !!parent && (parent.kind === "database" || isInDatabase(parent));
  };
  const levels = await levelsFor(db, actor, found.map((page) => page.id));
  const listed = new Map(found.filter((page) => levels.has(page.id) && !isInDatabase(page)).map((page) => [page.id, page]));

  const above = new Map<string, (typeof found)[number]>();
  if (hierarchy && listed.size) {
    const ids = [...(await loadAncestry(db, [...listed.keys()])).keys()].filter((id) => !listed.has(id));
    const visible = await levelsFor(db, actor, ids);
    if (visible.size) for (const page of await db.select(columns).from(pages).where(inArray(pages.id, [...visible.keys()]))) above.set(page.id, page);
  }
  // Only the pages between an archived one and the top, or the first page that this person cannot open.
  const wanted = new Map<string, (typeof found)[number]>();
  for (const page of listed.values()) {
    for (let current = above.get(page.parentId ?? ""); current && !wanted.has(current.id); current = above.get(current.parentId ?? "")) wanted.set(current.id, current);
  }
  const all = new Map([...listed, ...wanted]);
  return [...all.values()]
    .map((page) => ({
      id: page.id,
      parentId: page.parentId && all.has(page.parentId) ? page.parentId : null,
      kind: page.kind,
      title: page.title,
      icon: page.icon,
      position: page.position,
      archivedAt: page.archivedAt,
      archivedBy: page.archivedBy,
      placeholder: !page.archivedAt,
      canRestore: page.archiveRootId === page.id && !archived.has(page.parentId ?? "") && atLeast(levels.get(page.id), "edit"),
    }))
    .sort(byPosition);
}

/** Delete pages for good. Returns the stored files that nothing refers to any more. */
export async function destroyPages(db: Db, roots: string[]): Promise<string[]> {
  if (!roots.length) return [];
  return db.transaction(async (tx) => {
    const all = new Set(roots);
    for (const root of roots) for (const id of await descendantIds(tx, root)) all.add(id);
    const keys = await tx
      .selectDistinct({ key: files.storageKey })
      .from(files)
      .where(inArray(files.pageId, [...all]));
    await tx.delete(pages).where(inArray(pages.id, roots));
    if (!keys.length) return [];
    const wanted = keys.map((entry) => entry.key);
    const used = await tx.select({ key: files.storageKey }).from(files).where(inArray(files.storageKey, wanted));
    const kept = new Set(used.map((entry) => entry.key));
    return wanted.filter((key) => !kept.has(key));
  });
}
