import { and, eq, inArray, sql } from "drizzle-orm";
import { atLeast, resolveLevel, type AccessNode, type Level, type Role } from "../shared/access.ts";
import { pageGrants, pages, shares, type Db } from "./db/index.ts";
import { badRequest, forbidden, notFound } from "./lib/errors.ts";

export interface Actor {
  id: string;
  role: Role;
}

export type PageRow = typeof pages.$inferSelect;

/** Run raw SQL. Both drivers return the rows under `rows`. */
export async function rows<T>(db: Db, query: ReturnType<typeof sql>): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

/** The given pages and everything above them. */
export async function loadAncestry(db: Db, ids: string[]): Promise<Map<string, AccessNode>> {
  if (!ids.length) return new Map();
  const found = await rows<AccessNode>(
    db,
    sql`with recursive up as (
      select id, parent_id, access, workspace_level, owner_id from pages where id in ${ids}
      union
      select p.id, p.parent_id, p.access, p.workspace_level, p.owner_id from pages p join up on p.id = up.parent_id
    ) select id, parent_id as "parentId", access, workspace_level as "workspaceLevel", owner_id as "ownerId" from up`,
  );
  return new Map(found.map((node) => [node.id, node]));
}

/** What this person may do with each of the pages. Pages they cannot open are left out. */
export async function levelsFor(db: Db, actor: Actor, ids: string[]): Promise<Map<string, Level>> {
  const nodes = await loadAncestry(db, [...new Set(ids)]);
  if (!nodes.size) return new Map();
  const grants = await db
    .select()
    .from(pageGrants)
    .where(and(eq(pageGrants.userId, actor.id), inArray(pageGrants.pageId, [...nodes.keys()])));
  const byPage = new Map(grants.map((grant) => [grant.pageId, grant.level]));
  const levels = new Map<string, Level>();
  for (const id of ids) {
    const level = resolveLevel(actor, id, (key) => nodes.get(key), (key) => byPage.get(key));
    if (level) levels.set(id, level);
  }
  return levels;
}

export async function levelFor(db: Db, actor: Actor, id: string): Promise<Level | null> {
  return (await levelsFor(db, actor, [id])).get(id) ?? null;
}

/**
 * Load a page and check the person's level on it. Pages out of reach look the same as pages that do not exist.
 * Archived pages can only be read, unless the caller says it can handle them.
 */
export async function requirePage(
  db: Db,
  actor: Actor,
  id: string,
  required: Level,
  options: { trashed?: boolean; archived?: boolean } = {},
): Promise<PageRow & { level: Level }> {
  const [page] = await db.select().from(pages).where(eq(pages.id, id));
  const level = page && (await levelFor(db, actor, id));
  if (!page || !level) throw notFound();
  if (page.trashedAt && !options.trashed) throw notFound();
  if (!atLeast(level, required)) throw forbidden();
  if (page.archivedAt && required !== "view" && !options.archived) throw badRequest("This page is archived. Restore it to make changes.");
  return { ...page, level };
}

/** Every page below the given one, without the page itself. */
export async function descendantIds(db: Db, id: string): Promise<string[]> {
  const found = await rows<{ id: string }>(
    db,
    sql`with recursive down as (
      select id from pages where parent_id = ${id}
      union
      select p.id from pages p join down on p.parent_id = down.id
    ) select id from down`,
  );
  return found.map((row) => row.id);
}

/** People who can open a page, out of the given candidates. */
export async function canOpen(db: Db, pageId: string, people: Actor[]): Promise<Set<string>> {
  if (!people.length) return new Set();
  const nodes = await loadAncestry(db, [pageId]);
  const grants = await db
    .select()
    .from(pageGrants)
    .where(inArray(pageGrants.pageId, [...nodes.keys(), pageId]));
  const allowed = people.filter((person) =>
    resolveLevel(
      person,
      pageId,
      (key) => nodes.get(key),
      (key) => grants.find((grant) => grant.pageId === key && grant.userId === person.id)?.level,
    ),
  );
  return new Set(allowed.map((person) => person.id));
}

/**
 * Whether a public link gives access to a page: it is the shared page, or it
 * is below it with nothing private in between.
 */
export async function requireShared(db: Db, shareId: string, pageId?: string): Promise<{ page: PageRow; root: PageRow; includeSubpages: boolean }> {
  const [share] = await db.select().from(shares).where(eq(shares.id, shareId));
  if (!share) throw notFound();
  const targetId = pageId ?? share.pageId;
  const nodes = await loadAncestry(db, [targetId]);
  let current = nodes.get(targetId);
  while (current && current.id !== share.pageId) {
    if (!share.includeSubpages || current.access === "private") throw notFound();
    current = current.parentId ? nodes.get(current.parentId) : undefined;
  }
  if (!current) throw notFound();
  const found = await db.select().from(pages).where(inArray(pages.id, [targetId, share.pageId]));
  const page = found.find((entry) => entry.id === targetId);
  const root = found.find((entry) => entry.id === share.pageId);
  if (!page || !root || page.trashedAt || root.trashedAt || page.archivedAt || root.archivedAt) throw notFound();
  return { page, root, includeSubpages: share.includeSubpages };
}
