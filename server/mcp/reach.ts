import { and, eq, isNull, sql } from "drizzle-orm";
import { atLeast, type AccessNode, type McpAccess } from "../../shared/access.ts";
import { levelsFor, rows, type Actor } from "../access.ts";
import { pageGrants, pages, type Db } from "../db/index.ts";
import { badRequest, forbidden, notFound } from "../lib/errors.ts";
import { loadSections } from "../sections.ts";

/** Somebody whose app is connected. It can do what they can, as far as the sections and their key allow. */
export interface KeyOwner extends Actor {
  name: string;
  privateAccess: McpAccess;
}

/** Private pages are not in a section. For apps, those of the person and those others shared with them are like two more. */
export type Place = "private" | "shared" | (string & {});

interface Node extends AccessNode {
  sectionId: string | null;
  kind: "page" | "database";
  title: string;
  icon: string | null;
  locked: boolean;
  isIndex: boolean;
  /** In the trash, in the archive or a template. */
  away: boolean;
}

export interface Reached {
  id: string;
  parentId: string | null;
  kind: "page" | "database";
  title: string;
  icon: string | null;
  locked: boolean;
  isIndex: boolean;
  place: Place;
  /** What limits who can see it: the page that is restricted, or the person whose private pages it is in. */
  audience: string | null;
  canWrite: boolean;
}

export const privateAudience = (ownerId: string | null) => `private:${ownerId}`;

/**
 * Which of these pages an app may open: those its owner can open, below a page in a section that an administrator
 * opened for apps, or among private pages if the owner allowed that. Everything apps do has to go through here.
 */
export async function reachOf(db: Db, owner: KeyOwner, ids: string[]): Promise<Map<string, Reached>> {
  const reached = new Map<string, Reached>();
  if (!ids.length) return reached;
  const [sections, levels, found] = await Promise.all([
    loadSections(db),
    levelsFor(db, owner, ids),
    rows<Node>(
      db,
      sql`with recursive up as (
        select id, parent_id from pages where id in ${[...new Set(ids)]}
        union
        select p.id, p.parent_id from pages p join up on p.id = up.parent_id
      ) select p.id, p.parent_id as "parentId", p.access, p.workspace_level as "workspaceLevel", p.owner_id as "ownerId", p.section_id as "sectionId",
               p.kind, p.title, p.icon, p.locked, p.is_index as "isIndex", (p.trashed_at is not null or p.archived_at is not null or p.is_template) as away
        from up join pages p on p.id = up.id`,
    ),
  ]);
  const nodes = new Map(found.map((node) => [node.id, node]));
  for (const id of ids) {
    const page = nodes.get(id);
    const level = levels.get(id);
    if (!page || page.away || !level) continue;
    let root = page;
    let restricted = page.access === "private" ? page : null;
    while (root.parentId && nodes.has(root.parentId)) {
      root = nodes.get(root.parentId)!;
      if (root.access === "private") restricted ??= root;
    }
    if (root.away) continue;
    const isPrivate = root.access !== "workspace";
    // As in the sidebar, a page without a section is in the first one.
    const section = isPrivate ? null : (sections.find((entry) => entry.id === root.sectionId) ?? sections[0]);
    const access = isPrivate ? owner.privateAccess : (section?.mcpAccess ?? "none");
    if (access === "none") continue;
    // Guests do not know about sections.
    const place = isPrivate ? (root.ownerId === owner.id ? "private" : "shared") : owner.role === "guest" ? "shared" : section!.id;
    const audience = !restricted ? null : restricted === root ? privateAudience(root.ownerId) : restricted.id;
    const { parentId, kind, title, icon, locked, isIndex } = page;
    reached.set(id, { id, parentId, kind, title, icon, locked, isIndex, place, audience, canWrite: access === "write" && atLeast(level, "edit") });
  }
  return reached;
}

export async function requireReach(db: Db, owner: KeyOwner, id: string, access: "read" | "write"): Promise<Reached> {
  const page = (await reachOf(db, owner, [id])).get(id);
  if (!page) throw notFound();
  if (access === "write") {
    if (!page.canWrite) throw forbidden("This page can only be read. Either its section or the key allows apps only to read, or the person you act for may not change it.");
    if (page.locked) throw badRequest("This page is locked. Somebody has to unlock it in Mindframe first.");
  }
  return page;
}

/** The top pages that others shared with this person one by one. */
export async function sharedIds(db: Db, owner: KeyOwner): Promise<string[]> {
  const found = await db
    .select({ id: pages.id, parentId: pages.parentId })
    .from(pageGrants)
    .innerJoin(pages, eq(pages.id, pageGrants.pageId))
    .where(and(eq(pageGrants.userId, owner.id), isNull(pages.trashedAt)));
  const reached = await reachOf(db, owner, found.flatMap((page) => [page.id, ...(page.parentId ? [page.parentId] : [])]));
  // Those at the top of a section or among the own pages are listed there.
  return found.filter((page) => reached.has(page.id) && (page.parentId ? !reached.has(page.parentId) : reached.get(page.id)!.place === "shared")).map((page) => page.id);
}

/** The places this person's apps know about, with what they may do there at most. */
export async function placesFor(db: Db, owner: KeyOwner): Promise<{ id: Place; name: string; access: McpAccess }[]> {
  const sections = owner.role === "guest" ? [] : (await loadSections(db)).filter((section) => section.mcpAccess !== "none");
  return [
    ...sections.map(({ id, name, mcpAccess }) => ({ id, name, access: mcpAccess })),
    ...(owner.privateAccess === "none" ? [] : [{ id: "private", name: "Private", access: owner.privateAccess }]),
  ];
}
