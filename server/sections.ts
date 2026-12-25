import { eq } from "drizzle-orm";
import { byPosition, keyBetween } from "../shared/order.ts";
import type { Actor, PageRow } from "./access.ts";
import { getWorkspace } from "./auth/accounts.ts";
import { pages, sections, type Db } from "./db/index.ts";
import { badRequest } from "./lib/errors.ts";
import { lockTree } from "./pages.ts";

/**
 * The top level of the workspace is divided into sections. "private" is the section that everybody has for
 * themselves, "workspace" the first one that is open to all members, and anything else the id of one of those.
 */
export type SectionWish = "private" | "workspace" | (string & {});

const NO_PRIVATE_SPACE = "Private pages are turned off in this workspace.";
const GONE = "This section no longer exists. Choose another one.";
/** Names the sidebar uses for lists that work differently. */
const TAKEN = ["private", "favorites", "shared with me"];

export const loadSections = async (db: Db) => (await db.select().from(sections)).sort(byPosition);

/** The id of an open section. Refuses one that was deleted in the meantime. */
export async function findSection(db: Db, wish: SectionWish = "workspace"): Promise<string> {
  const all = await loadSections(db);
  const found = wish === "workspace" ? all[0] : all.find((section) => section.id === wish);
  if (!found) throw badRequest(GONE);
  return found.id;
}

export const hasPrivateSpace = async (db: Db): Promise<boolean> => (await getWorkspace(db))?.privateSpace ?? true;

/** Where something new at the top level goes. Without a wish that is the private section, if there is one. */
export async function placeFor(db: Db, actor: Actor, wish?: SectionWish): Promise<{ access: "workspace" | "private"; sectionId: string | null }> {
  const allowed = await hasPrivateSpace(db);
  if (wish === "private" && !allowed) throw badRequest(NO_PRIVATE_SPACE);
  if (wish === "private" || (!wish && allowed)) return { access: "private", sectionId: null };
  if (actor.role === "guest") {
    throw badRequest(wish ? "Guests cannot add pages to the workspace." : "Open a page that was shared with you, and add your page there.");
  }
  return { access: "workspace", sectionId: await findSection(db, wish) };
}

/** Refuse to make a page private at the top level when there is no private section. One that is there already may stay. */
export async function requirePrivateSpace(db: Db, page: Pick<PageRow, "parentId" | "access">): Promise<void> {
  if (page.parentId === null && page.access === "private") return;
  if (!(await hasPrivateSpace(db))) throw badRequest(NO_PRIVATE_SPACE);
}

async function requireFreeName(db: Db, name: string, id?: string): Promise<void> {
  const same = (other: string) => other.toLowerCase() === name.toLowerCase();
  if (TAKEN.some(same)) throw badRequest(`“${name}” already has a meaning in the sidebar. Choose another name.`);
  if ((await loadSections(db)).some((section) => section.id !== id && same(section.name))) throw badRequest(`There is already a section called “${name}”.`);
}

export async function createSection(db: Db, name: string): Promise<string> {
  return db.transaction(async (tx) => {
    await lockTree(tx);
    await requireFreeName(tx, name);
    const [created] = await tx.insert(sections).values({ name, position: keyBetween((await loadSections(tx)).at(-1)?.position, null) }).returning();
    return created!.id;
  });
}

/** The section of this name, added when there is none. The caller holds the lock. */
export async function sectionNamed(tx: Db, name: string): Promise<string> {
  const all = await loadSections(tx);
  const wanted = name.trim().slice(0, 100);
  const found = all.find((section) => section.name.toLowerCase() === wanted.toLowerCase());
  if (found) return found.id;
  if (!wanted || TAKEN.includes(wanted.toLowerCase())) return all[0]!.id;
  const [created] = await tx.insert(sections).values({ name: wanted, position: keyBetween(all.at(-1)?.position, null) }).returning();
  return created!.id;
}

export async function renameSection(db: Db, id: string, name: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockTree(tx);
    await findSection(tx, id);
    await requireFreeName(tx, name, id);
    await tx.update(sections).set({ name }).where(eq(sections.id, id));
  });
}

/** Put a section behind another one, or first. */
export async function moveSection(db: Db, id: string, afterId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await lockTree(tx);
    await findSection(tx, id);
    const others = (await loadSections(tx)).filter((section) => section.id !== id);
    const index = afterId ? others.findIndex((section) => section.id === afterId) : -1;
    if (afterId && index < 0) throw badRequest(GONE);
    await tx.update(sections).set({ position: keyBetween(others[index]?.position, others[index + 1]?.position) }).where(eq(sections.id, id));
  });
}

/** Delete a section. Its pages go to another one, also those in the archive and the trash. */
export async function removeSection(db: Db, id: string, moveTo: string): Promise<void> {
  if (id === moveTo) throw badRequest("Choose another section for the pages.");
  await db.transaction(async (tx) => {
    await lockTree(tx);
    await findSection(tx, id);
    await findSection(tx, moveTo);
    await tx.update(pages).set({ sectionId: moveTo }).where(eq(pages.sectionId, id));
    await tx.delete(sections).where(eq(sections.id, id));
  });
}
