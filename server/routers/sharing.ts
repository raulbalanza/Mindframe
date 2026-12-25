import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { LEVELS, resolveLevel } from "../../shared/access.ts";
import { linkedPages } from "../../shared/editor/json.ts";
import { randomToken } from "../lib/crypto.ts";
import { descendantIds, loadAncestry, requirePage, requireShared } from "../access.ts";
import { getWorkspace } from "../auth/accounts.ts";
import { pageGrants, pages, shares, users } from "../db/index.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { notify } from "../notify.ts";
import { claim, loadDatabase, pagesBelow } from "../pages.ts";
import { findSection, requirePrivateSpace } from "../sections.ts";
import { authed, publicProcedure, router, type Context } from "../trpc.ts";
import { loadRows } from "./databases.ts";

const id = z.object({ id: z.uuid() });

async function changed(ctx: Context, pageId: string) {
  ctx.docs.recheck([pageId, ...(await descendantIds(ctx.db, pageId))]);
  ctx.events.broadcast({ type: "tree" }, { type: "page", id: pageId });
}

export const sharingRouter = router({
  get: authed.input(id).query(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "view");
    const chain = await loadAncestry(ctx.db, [page.id]);
    // The page whose rules apply here: the first one going up that does not inherit.
    let source = chain.get(page.id);
    const path: string[] = [];
    while (source) {
      path.push(source.id);
      if (source.access !== "inherit" || !source.parentId) break;
      source = chain.get(source.parentId);
    }
    const [grants, people, [share]] = await Promise.all([
      ctx.db.select().from(pageGrants).where(inArray(pageGrants.pageId, path)),
      ctx.db.select().from(users),
      ctx.db.select().from(shares).where(eq(shares.pageId, page.id)),
    ]);
    const grantOf = (userId: string) => (pageId: string) => grants.find((grant) => grant.pageId === pageId && grant.userId === userId)?.level;
    const withAccess = [...new Set([...(source?.ownerId ? [source.ownerId] : []), ...grants.map((grant) => grant.userId)])].flatMap((userId) => {
      const person = people.find((entry) => entry.id === userId && !entry.deactivatedAt);
      const level = person && resolveLevel(person, page.id, (key) => chain.get(key), grantOf(userId));
      if (!person || !level) return [];
      return [{ userId, level, isOwner: source?.ownerId === userId, direct: grantOf(userId)(page.id) ?? null }];
    });
    return {
      level: page.level,
      access: page.access,
      hasParent: Boolean(page.parentId),
      effectiveAccess: source?.access ?? "private",
      workspaceLevel: source?.workspaceLevel ?? "full",
      inherited: source?.id !== page.id,
      people: withAccess,
      share: share ? { url: `${ctx.env.APP_URL}/s/${share.id}`, includeSubpages: share.includeSubpages } : null,
    };
  }),

  setAccess: authed
    .input(z.object({ id: z.uuid(), access: z.enum(["inherit", "workspace", "private"]), workspaceLevel: z.enum(LEVELS).optional() }))
    .mutation(async ({ ctx, input }) => {
      const page = await requirePage(ctx.db, ctx.user, input.id, "full");
      if (input.access === "inherit" && !page.parentId) throw badRequest("A page at the top level has nothing to inherit from.");
      if (input.access === "workspace" && ctx.user.role === "guest") throw badRequest("Guests cannot open a page to the workspace.");
      if (input.access === "private" && !page.parentId) await requirePrivateSpace(ctx.db, page);
      const change = input.access === page.access ? {} : await claim(ctx.db, ctx.user, page, input.access);
      // Back to the section it was in before, if there was one.
      const sectionId = input.access === "workspace" && !page.parentId ? (page.sectionId ?? (await findSection(ctx.db))) : page.sectionId;
      await ctx.db
        .update(pages)
        .set({ access: input.access, ...change, sectionId, workspaceLevel: input.workspaceLevel ?? page.workspaceLevel })
        .where(eq(pages.id, page.id));
      await changed(ctx, page.id);
    }),

  grant: authed
    .input(z.object({ id: z.uuid(), userIds: z.array(z.uuid()).min(1).max(50), level: z.enum(LEVELS) }))
    .mutation(async ({ ctx, input }) => {
      const page = await requirePage(ctx.db, ctx.user, input.id, "full");
      const people = await ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, input.userIds));
      if (!people.length) throw notFound("person");
      const existing = await ctx.db
        .select()
        .from(pageGrants)
        .where(and(eq(pageGrants.pageId, page.id), inArray(pageGrants.userId, input.userIds)));
      for (const person of people) {
        await ctx.db
          .insert(pageGrants)
          .values({ pageId: page.id, userId: person.id, level: input.level })
          .onConflictDoUpdate({ target: [pageGrants.pageId, pageGrants.userId], set: { level: input.level } });
      }
      await changed(ctx, page.id);
      const fresh = people.filter((person) => !existing.some((grant) => grant.userId === person.id));
      await notify(ctx.db, ctx.events, fresh.map((person) => ({ userId: person.id, actorId: ctx.user.id, type: "share", pageId: page.id })));
    }),

  revoke: authed.input(z.object({ id: z.uuid(), userId: z.uuid() })).mutation(async ({ ctx, input }) => {
    // Anybody may leave a page that was shared with them.
    await requirePage(ctx.db, ctx.user, input.id, input.userId === ctx.user.id ? "view" : "full");
    await ctx.db.delete(pageGrants).where(and(eq(pageGrants.pageId, input.id), eq(pageGrants.userId, input.userId)));
    await changed(ctx, input.id);
  }),

  setPublic: authed.input(z.object({ id: z.uuid(), enabled: z.boolean(), includeSubpages: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "full");
    if (input.enabled) {
      const { includeSubpages } = input;
      await ctx.db
        .insert(shares)
        .values({ id: randomToken().slice(0, 22), pageId: page.id, includeSubpages, createdBy: ctx.user.id })
        .onConflictDoUpdate({ target: shares.pageId, set: { includeSubpages } });
    } else await ctx.db.delete(shares).where(eq(shares.pageId, page.id));
    ctx.events.broadcast({ type: "page", id: page.id });
  }),
});

/** Read-only access through a public link, without an account. */
export const publicRouter = router({
  page: publicProcedure.input(z.object({ shareId: z.string().max(64), pageId: z.uuid().optional() })).query(async ({ ctx, input }) => {
    ctx.limiter.hit(`public:${ctx.req.ip}`, 600, 60_000);
    const { page, root, includeSubpages } = await requireShared(ctx.db, input.shareId, input.pageId);
    const reachable = async (pageId: string) => {
      try {
        return (await requireShared(ctx.db, input.shareId, pageId)).page;
      } catch {
        return null;
      }
    };
    const body = page.kind === "page" ? await ctx.docs.read(page.id) : null;
    const links: { id: string; title: string; icon: string | null; kind: "page" | "database" }[] = [];
    const databases = [];
    const wanted = new Set(page.kind === "database" ? [page.id] : body ? linkedPages(body).slice(0, 200) : []);
    const names = new Set<string>();
    for (const pageId of wanted) {
      const linked = await reachable(pageId);
      if (!linked) continue;
      links.push({ id: linked.id, title: linked.title, icon: linked.icon, kind: linked.kind });
      if (linked.kind !== "database") continue;
      const { properties, views } = await loadDatabase(ctx.db, linked.id);
      const found = await loadRows(ctx.db, linked.id, (row) => row.access !== "private");
      const people = properties.filter((property) => ["person", "created_by", "updated_by"].includes(property.type));
      for (const row of found) {
        for (const property of people) {
          const value = property.type === "created_by" ? [row.createdBy] : property.type === "updated_by" ? [row.updatedBy] : row.properties[property.id];
          if (Array.isArray(value)) value.forEach((userId) => userId && names.add(userId));
        }
        // Who touched a row is only shown when the database has a column for it.
        if (!people.some((property) => property.type === "created_by")) row.createdBy = null;
        if (!people.some((property) => property.type === "updated_by")) row.updatedBy = null;
      }
      databases.push({ id: linked.id, title: linked.title, icon: linked.icon, properties, views, rows: found, rowsOpen: includeSubpages });
    }
    const people = names.size ? await ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...names])) : [];
    const breadcrumb: { id: string; title: string; icon: string | null }[] = [];
    if (page.id !== root.id) {
      const chain = await loadAncestry(ctx.db, [page.id]);
      const titles = await ctx.db.select({ id: pages.id, title: pages.title, icon: pages.icon }).from(pages).where(inArray(pages.id, [...chain.keys()]));
      for (let key = chain.get(page.id)?.parentId; key; key = key === root.id ? null : chain.get(key)?.parentId) {
        const entry = titles.find((title) => title.id === key);
        if (entry) breadcrumb.unshift(entry);
      }
    }
    return {
      id: page.id,
      kind: page.kind,
      title: page.title,
      icon: page.icon,
      cover: page.cover,
      fullWidth: page.fullWidth,
      smallText: page.smallText,
      updatedAt: page.updatedAt,
      body,
      /** Set for index pages: the pages inside it that the link opens too. */
      index: page.isIndex ? await pagesBelow(ctx.db, page, async (found) => new Set(includeSubpages ? found.filter((entry) => entry.access !== "private").map((entry) => entry.id) : [])) : null,
      breadcrumb,
      links,
      databases,
      people,
      workspace: (await getWorkspace(ctx.db))?.name ?? "Mindframe",
    };
  }),
});
