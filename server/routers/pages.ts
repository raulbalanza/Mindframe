import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { atLeast, resolveLevel, type AccessMode, type AccessNode, type Level } from "../../shared/access.ts";
import { COLORS } from "../../shared/colors.ts";
import { parseValue, type PropertyValue } from "../../shared/database.ts";
import { EMPTY_DOC } from "../../shared/editor/json.ts";
import { fromMarkdown } from "../../shared/editor/markdown.ts";
import { keyBetween } from "../../shared/order.ts";
import { descendantIds, levelsFor, loadAncestry, requirePage, rows } from "../access.ts";
import { favorites, files, pageGrants, pageLinks, pages, revisions, shares, visits } from "../db/index.ts";
import { getWorkspace } from "../auth/accounts.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { removeFiles } from "../lib/storage.ts";
import { csvToDatabase } from "../import.ts";
import { archivedAbove, archivePage, createPage, DEFAULT_DATABASE, defineDatabase, destroyPages, duplicatePage, loadArchive, loadDatabase, movePage, restorePage, trashPage, unarchivePage } from "../pages.ts";
import { hasPrivateSpace, loadSections, placeFor } from "../sections.ts";
import { decodeDoc } from "../docs.ts";
import { authed, memberOnly, router } from "../trpc.ts";

const id = z.object({ id: z.uuid() });
export const iconInput = z.string().max(32).nullable();
const coverInput = z
  .string()
  .regex(new RegExp(`^(wash:(${COLORS.join("|")})|file:[0-9a-f-]{36})$`))
  .nullable();

/** See `SectionWish`. */
const sectionInput = z.union([z.enum(["workspace", "private"]), z.uuid()]).optional();

interface TreeRow extends AccessNode {
  sectionId: string | null;
  kind: "page" | "database";
  title: string;
  icon: string | null;
  position: string;
}

const ARCHIVED_COPY = "This page is archived. Restore it to copy it.";

export const pagesRouter = router({
  /** Every page for the sidebar. Rows of databases are left out. */
  tree: authed.query(async ({ ctx }) => {
    const all = await rows<TreeRow>(
      ctx.db,
      sql`with recursive tree as (
        select id, parent_id, access, workspace_level, owner_id, section_id, kind, title, icon, position
        from pages where parent_id is null and trashed_at is null and archived_at is null and not is_template
        union all
        select p.id, p.parent_id, p.access, p.workspace_level, p.owner_id, p.section_id, p.kind, p.title, p.icon, p.position
        from pages p join tree t on p.parent_id = t.id where p.trashed_at is null and p.archived_at is null and t.kind <> 'database'
      ) select id, parent_id as "parentId", access, workspace_level as "workspaceLevel", owner_id as "ownerId", section_id as "sectionId",
               kind, title, icon, position from tree`,
    );
    const grants = await ctx.db.select().from(pageGrants).where(eq(pageGrants.userId, ctx.user.id));
    const nodes = new Map(all.map((page) => [page.id, page]));
    const granted = new Map(grants.map((grant) => [grant.pageId, grant.level]));
    const level = (pageId: string) =>
      resolveLevel(ctx.user, pageId, (key) => nodes.get(key), (key) => granted.get(key));
    const visible = new Map<string, TreeRow & { level: Level }>();
    for (const page of all) {
      const allowed = level(page.id);
      if (allowed) visible.set(page.id, { ...page, level: allowed });
    }
    // Rows shared one by one are not in the tree, but belong under "Shared".
    const loose = grants.map((grant) => grant.pageId).filter((pageId) => !nodes.has(pageId));
    if (loose.length) {
      const extra = await ctx.db.select().from(pages).where(and(inArray(pages.id, loose), isNull(pages.trashedAt), isNull(pages.archivedAt), eq(pages.isTemplate, false)));
      const levels = await levelsFor(ctx.db, ctx.user, extra.map((page) => page.id));
      const reachable = await levelsFor(ctx.db, ctx.user, extra.flatMap((page) => page.parentId ?? []));
      for (const page of extra) {
        const allowed = levels.get(page.id);
        if (allowed && !(page.parentId && reachable.has(page.parentId))) visible.set(page.id, { ...page, level: allowed });
      }
    }
    const open = (await loadSections(ctx.db)).map((entry) => entry.id);
    return [...visible.values()].map((page) => {
      const isRoot = !page.parentId || !visible.has(page.parentId);
      const section = !isRoot
        ? null
        : page.parentId === null && page.access === "workspace" && ctx.user.role !== "guest"
          ? ("workspace" as const)
          : page.parentId === null && page.ownerId === ctx.user.id
            ? ("private" as const)
            : ("shared" as const);
      return {
        id: page.id,
        parentId: isRoot ? null : page.parentId,
        kind: page.kind,
        title: page.title,
        icon: page.icon,
        position: page.position,
        level: page.level,
        restricted: !isRoot && page.access === "private",
        section,
        /** Which one, for "workspace". */
        sectionId: section === "workspace" ? (open.find((entry) => entry === page.sectionId) ?? open[0] ?? null) : null,
      };
    });
  }),

  get: authed.input(id).query(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "view", { trashed: true });
    const chain = await loadAncestry(ctx.db, [page.id]);
    const above = [...chain.keys()].filter((key) => key !== page.id);
    const [levels, ancestors, [favorite], [share], links, properties] = await Promise.all([
      levelsFor(ctx.db, ctx.user, above),
      above.length ? ctx.db.select().from(pages).where(inArray(pages.id, above)) : [],
      ctx.db.select().from(favorites).where(and(eq(favorites.userId, ctx.user.id), eq(favorites.pageId, page.id))),
      ctx.db.select().from(shares).where(eq(shares.pageId, page.id)),
      ctx.db
        .select({ id: pages.id, title: pages.title, icon: pages.icon })
        .from(pageLinks)
        .innerJoin(pages, eq(pages.id, pageLinks.sourceId))
        .where(and(eq(pageLinks.targetId, page.id), isNull(pages.trashedAt), isNull(pages.archivedAt))),
      page.parentId ? loadDatabase(ctx.db, page.parentId).then((database) => database.properties) : [],
    ]);
    const linkLevels = await levelsFor(ctx.db, ctx.user, links.map((link) => link.id));
    const byId = new Map(ancestors.map((entry) => [entry.id, entry]));
    const breadcrumb: { id: string; title: string; icon: string | null; kind: "page" | "database"; archived: boolean }[] = [];
    for (let key = page.parentId; key; key = byId.get(key)?.parentId ?? null) {
      const entry = byId.get(key);
      if (!entry || !levels.has(key)) break;
      breadcrumb.unshift({ id: entry.id, title: entry.title, icon: entry.icon, kind: entry.kind, archived: Boolean(entry.archivedAt) });
    }
    const first = page.archivedAt ? await archivedAbove(ctx.db, page) : null;
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    return {
      id: page.id,
      parentId: page.parentId,
      kind: page.kind,
      title: page.title,
      icon: page.icon,
      cover: page.cover,
      fullWidth: page.fullWidth,
      smallText: page.smallText,
      locked: page.locked,
      isTemplate: page.isTemplate,
      access: page.access,
      properties: page.properties,
      createdAt: page.createdAt,
      createdBy: page.createdBy,
      updatedAt: page.updatedAt,
      updatedBy: page.updatedBy,
      trashed: Boolean(page.trashedAt),
      /** Archived pages can be read, not changed. `first` is the archived page above, which has to be restored before. */
      archived: page.archivedAt && { at: page.archivedAt, by: page.archivedBy, first: first && { id: first.id, title: levels.has(first.id) ? first.title : null } },
      level: page.level,
      breadcrumb,
      favorite: Boolean(favorite),
      isPublic: Boolean(share),
      backlinks: links.filter((link) => linkLevels.has(link.id)),
      /** Set when the page is a row, so its values can be shown and edited. */
      row: parent?.kind === "database" ? { databaseId: parent.id, properties } : null,
    };
  }),

  /** Titles and icons for links in a text. Pages out of reach are simply missing. */
  titles: authed.input(z.object({ ids: z.array(z.uuid()).max(500) })).query(async ({ ctx, input }) => {
    if (!input.ids.length) return [];
    const levels = await levelsFor(ctx.db, ctx.user, input.ids);
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, kind: pages.kind, trashedAt: pages.trashedAt, archivedAt: pages.archivedAt })
      .from(pages)
      .where(inArray(pages.id, input.ids));
    return found.filter((page) => levels.has(page.id)).map(({ trashedAt, archivedAt, ...page }) => ({ ...page, trashed: Boolean(trashedAt), archived: Boolean(archivedAt) }));
  }),

  visit: authed.input(id).mutation(async ({ ctx, input }) => {
    await requirePage(ctx.db, ctx.user, input.id, "view");
    await ctx.db
      .insert(visits)
      .values({ userId: ctx.user.id, pageId: input.id })
      .onConflictDoUpdate({ target: [visits.userId, visits.pageId], set: { visitedAt: new Date() } });
  }),

  recent: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, cover: pages.cover, kind: pages.kind, updatedAt: pages.updatedAt, visitedAt: visits.visitedAt })
      .from(visits)
      .innerJoin(pages, eq(pages.id, visits.pageId))
      .where(and(eq(visits.userId, ctx.user.id), isNull(pages.trashedAt), isNull(pages.archivedAt), eq(pages.isTemplate, false)))
      .orderBy(desc(visits.visitedAt))
      .limit(30);
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => levels.has(page.id)).slice(0, 12);
  }),

  create: authed
    .input(
      z.object({
        id: z.uuid().optional(),
        parentId: z.uuid().nullable().default(null),
        section: sectionInput,
        kind: z.enum(["page", "database"]).default("page"),
        title: z.string().max(1000).default(""),
        icon: iconInput.optional(),
        properties: z.record(z.uuid(), z.unknown()).optional(),
        templateId: z.uuid().optional(),
        /** Also show the new page as a block at the end of its parent. */
        addToParent: z.boolean().default(false),
        afterId: z.uuid().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const parent = input.parentId ? await requirePage(ctx.db, ctx.user, input.parentId, "edit") : null;
      const place: { access: AccessMode; sectionId: string | null } = parent ? { access: "inherit", sectionId: null } : await placeFor(ctx.db, ctx.user, input.section);
      let page;
      if (input.templateId) {
        const template = await requirePage(ctx.db, ctx.user, input.templateId, "view");
        page = await duplicatePage(ctx.db, ctx.user, template, { parentId: input.parentId, ...place });
      } else {
        const properties: Record<string, PropertyValue> = {};
        if (parent?.kind === "database") {
          const { properties: defined } = await loadDatabase(ctx.db, parent.id);
          for (const property of defined) {
            if (!input.properties || !(property.id in input.properties)) {
              // A new row starts at the first status, unless it is told otherwise.
              const first = property.type === "status" && property.config.options?.[0];
              if (first) properties[property.id] = first.id;
              continue;
            }
            try {
              properties[property.id] = parseValue(property, input.properties[property.id]);
            } catch (error) {
              throw badRequest((error as Error).message);
            }
          }
        }
        page = await ctx.db.transaction(async (tx) => {
          const created = await createPage(tx, ctx.user, { ...input, ...place, properties, body: input.kind === "page" ? EMPTY_DOC : undefined });
          if (input.kind === "database") await defineDatabase(tx, created.id, DEFAULT_DATABASE.properties, DEFAULT_DATABASE.views);
          return created;
        });
      }
      if (parent?.kind === "page" && input.addToParent) {
        await ctx.docs.append(parent.id, ctx.user, page.kind === "database" ? "databaseBlock" : "subpage", { pageid: page.id });
      }
      ctx.events.broadcast(parent?.kind === "database" ? { type: "database", id: parent.id } : { type: "tree" });
      return { id: page.id, kind: page.kind };
    }),

  update: authed
    .input(
      z.object({
        id: z.uuid(),
        title: z.string().max(1000).optional(),
        icon: iconInput.optional(),
        cover: coverInput.optional(),
        fullWidth: z.boolean().optional(),
        smallText: z.boolean().optional(),
        locked: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input: { id: pageId, ...change } }) => {
      const page = await requirePage(ctx.db, ctx.user, pageId, "edit");
      if (page.locked && change.locked === undefined) throw badRequest("This page is locked. Unlock it from the page menu to make changes.");
      if (change.cover?.startsWith("file:")) {
        const [file] = await ctx.db.select().from(files).where(eq(files.id, change.cover.slice(5)));
        if (file?.pageId !== pageId) throw badRequest("Upload the cover to this page first.");
      }
      if (!Object.keys(change).length) return;
      await ctx.db.update(pages).set({ ...change, updatedAt: new Date(), updatedBy: ctx.user.id }).where(eq(pages.id, pageId));
      if (change.locked !== undefined) ctx.docs.recheck([pageId]);
      ctx.events.broadcast({ type: "page", id: pageId }, { type: "tree" });
      if (page.parentId) ctx.events.broadcast({ type: "database", id: page.parentId });
    }),

  move: authed
    .input(z.object({ id: z.uuid(), parentId: z.uuid().nullable(), section: sectionInput, afterId: z.uuid().nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      const [before] = await ctx.db.select().from(pages).where(eq(pages.id, input.id));
      const moved = await movePage(ctx.db, ctx.user, input);
      if (before?.parentId !== moved.parentId || before?.access !== moved.access) {
        ctx.docs.recheck([input.id, ...(await descendantIds(ctx.db, input.id))]);
      }
      ctx.events.broadcast({ type: "tree" }, { type: "page", id: input.id });
      for (const parentId of new Set([before?.parentId, moved.parentId])) if (parentId) ctx.events.broadcast({ type: "database", id: parentId });
    }),

  duplicate: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "view");
    if (page.archivedAt) throw badRequest(ARCHIVED_COPY);
    const beside = page.parentId ? (await levelsFor(ctx.db, ctx.user, [page.parentId])).get(page.parentId) : null;
    const canStay = page.parentId ? atLeast(beside, "edit") : page.access === "workspace" && ctx.user.role !== "guest";
    // Not into the workspace instead: that could show the copy to people who cannot open the original.
    if (!canStay && !(await hasPrivateSpace(ctx.db))) {
      throw badRequest("Private pages are turned off in this workspace, so there is no place for a copy of this page.");
    }
    const copy = await duplicatePage(ctx.db, ctx.user, page, {
      parentId: canStay ? page.parentId : null,
      access: canStay && page.access === "workspace" ? "workspace" : "private",
      sectionId: canStay ? page.sectionId : null,
      title: page.title ? `${page.title} (copy)` : "",
      afterId: canStay ? page.id : undefined,
    });
    ctx.events.broadcast({ type: "tree" });
    if (copy.parentId) ctx.events.broadcast({ type: "database", id: copy.parentId });
    return { id: copy.id };
  }),

  templates: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, kind: pages.kind })
      .from(pages)
      .where(and(eq(pages.isTemplate, true), isNull(pages.parentId), isNull(pages.trashedAt)))
      .orderBy(pages.title);
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => levels.has(page.id));
  }),

  saveAsTemplate: memberOnly.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "view");
    if (page.archivedAt) throw badRequest(ARCHIVED_COPY);
    const template = await duplicatePage(ctx.db, ctx.user, page, { parentId: null, access: "workspace", isTemplate: true });
    return { id: template.id };
  }),

  setFavorite: authed.input(z.object({ id: z.uuid(), favorite: z.boolean() })).mutation(async ({ ctx, input }) => {
    const mine = and(eq(favorites.userId, ctx.user.id), eq(favorites.pageId, input.id));
    if (input.favorite) {
      await requirePage(ctx.db, ctx.user, input.id, "view");
      const existing = await ctx.db.select().from(favorites).where(eq(favorites.userId, ctx.user.id));
      const last = existing.map((entry) => entry.position).sort((a, b) => (a < b ? -1 : 1)).at(-1);
      await ctx.db.insert(favorites).values({ userId: ctx.user.id, pageId: input.id, position: keyBetween(last, null) }).onConflictDoNothing();
    } else await ctx.db.delete(favorites).where(mine);
    ctx.events.toUser(ctx.user.id, { type: "tree" }, { type: "page", id: input.id });
  }),

  favorites: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, kind: pages.kind, position: favorites.position })
      .from(favorites)
      .innerJoin(pages, eq(pages.id, favorites.pageId))
      .where(and(eq(favorites.userId, ctx.user.id), isNull(pages.trashedAt), isNull(pages.archivedAt)));
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => levels.has(page.id)).sort((a, b) => (a.position < b.position ? -1 : 1));
  }),

  trash: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "edit", { archived: true });
    if (page.archivedAt && page.archiveRootId !== page.id) throw badRequest("This page was archived together with a page above it. Restore that one first.");
    const ids = await trashPage(ctx.db, ctx.user, input.id);
    ctx.docs.recheck(ids);
    ctx.events.broadcast({ type: "tree" }, ...ids.slice(0, 50).map((pageId) => ({ type: "page" as const, id: pageId })));
    if (page.parentId) ctx.events.broadcast({ type: "database", id: page.parentId });
    if (page.archivedAt) return { archived: 0 };
    // Archived pages below go along, and nobody sees them in the sidebar. So say how many there were.
    const [archived] = await ctx.db.select({ count: count() }).from(pages).where(and(eq(pages.trashRootId, page.id), isNotNull(pages.archivedAt)));
    return { archived: archived!.count };
  }),

  archive: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "edit");
    if (page.isTemplate) throw badRequest("Templates cannot be archived.");
    const ids = await archivePage(ctx.db, ctx.user, page.id);
    ctx.docs.recheck(ids);
    ctx.events.broadcast({ type: "tree" }, ...ids.slice(0, 50).map((pageId) => ({ type: "page" as const, id: pageId })));
    for (const pageId of [page.id, page.parentId]) if (pageId) ctx.events.broadcast({ type: "database", id: pageId });
  }),

  unarchive: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "edit", { archived: true });
    if (!page.archivedAt) return;
    const ids = await unarchivePage(ctx.db, page);
    ctx.docs.recheck(ids);
    ctx.events.broadcast({ type: "tree" }, ...ids.slice(0, 50).map((pageId) => ({ type: "page" as const, id: pageId })));
    for (const pageId of [page.id, page.parentId]) if (pageId) ctx.events.broadcast({ type: "database", id: pageId });
  }),

  archived: authed.query(async ({ ctx }) => loadArchive(ctx.db, ctx.user, (await getWorkspace(ctx.db))?.archiveHierarchy ?? true)),

  trashed: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, kind: pages.kind, trashedAt: pages.trashedAt, trashedBy: pages.trashedBy })
      .from(pages)
      .where(and(isNotNull(pages.trashedAt), eq(pages.trashRootId, pages.id)))
      .orderBy(desc(pages.trashedAt))
      .limit(300);
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => atLeast(levels.get(page.id), "edit"));
  }),

  restore: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "edit", { trashed: true, archived: true });
    if (page.trashRootId !== page.id) throw badRequest("Restore the page this one was deleted with.");
    await restorePage(ctx.db, ctx.user, page);
    ctx.events.broadcast({ type: "tree" }, { type: "page", id: page.id });
    if (page.parentId) ctx.events.broadcast({ type: "database", id: page.parentId });
  }),

  destroy: authed.input(id).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "full", { trashed: true, archived: true });
    if (!page.trashedAt) throw badRequest("Move the page to the trash first.");
    await removeFiles(ctx.storage, await destroyPages(ctx.db, [page.id]));
    ctx.events.broadcast({ type: "tree" });
  }),

  search: authed.input(z.object({ query: z.string().max(200), limit: z.number().int().min(1).max(50).default(20), archived: z.boolean().default(false) })).query(async ({ ctx, input }) => {
    const words = input.query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
    if (!words.length) return [];
    const tsquery = words.map((word) => `${word}:*`).join(" & ");
    const inTitle = sql.join(words.map((word) => sql`p.title ilike ${`%${word}%`}`), sql` and `);
    const found = await rows<{ id: string; title: string; icon: string | null; kind: "page" | "database"; parentTitle: string | null; parentId: string | null; snippet: string | null; updatedAt: string; archived: boolean }>(
      ctx.db,
      sql`with q as (select to_tsquery('simple', ${tsquery}) as query)
      select p.id, p.title, p.icon, p.kind, p.updated_at as "updatedAt", p.archived_at is not null as archived, parent.id as "parentId", parent.title as "parentTitle",
        case when c.search @@ q.query then ts_headline('simple', left(c.text, 100000), q.query,
          'StartSel=' || chr(1) || ',StopSel=' || chr(2) || ',MaxFragments=1,MaxWords=18,MinWords=8') end as snippet
      from pages p cross join q
      left join page_content c on c.page_id = p.id
      left join pages parent on parent.id = p.parent_id
      where p.trashed_at is null and not p.is_template and (${input.archived} or p.archived_at is null) and ((${inTitle}) or c.search @@ q.query)
      order by p.archived_at is not null, (case when ${inTitle} then 1 else 0 end) desc,
        (case when p.title ilike ${`${words[0]}%`} then 1 else 0 end) desc,
        coalesce(ts_rank(c.search, q.query), 0) desc, p.updated_at desc
      limit 200`,
    );
    const levels = await levelsFor(ctx.db, ctx.user, [...found.map((page) => page.id), ...found.flatMap((page) => page.parentId ?? [])]);
    return found
      .filter((page) => levels.has(page.id))
      .slice(0, input.limit)
      .map(({ parentId, parentTitle, ...page }) => ({ ...page, parentTitle: parentId && levels.has(parentId) ? parentTitle || "Untitled" : null }));
  }),

  revisions: authed.input(id).query(async ({ ctx, input }) => {
    await requirePage(ctx.db, ctx.user, input.id, "view");
    return ctx.db
      .select({ id: revisions.id, title: revisions.title, authorId: revisions.authorId, createdAt: revisions.createdAt })
      .from(revisions)
      .where(eq(revisions.pageId, input.id))
      .orderBy(desc(revisions.createdAt));
  }),

  revision: authed.input(z.object({ id: z.uuid(), revisionId: z.uuid() })).query(async ({ ctx, input }) => {
    await requirePage(ctx.db, ctx.user, input.id, "view");
    const [revision] = await ctx.db.select().from(revisions).where(and(eq(revisions.id, input.revisionId), eq(revisions.pageId, input.id)));
    if (!revision) throw notFound("version");
    return { title: revision.title, body: decodeDoc(revision.state) };
  }),

  restoreRevision: authed.input(z.object({ id: z.uuid(), revisionId: z.uuid() })).mutation(async ({ ctx, input }) => {
    const page = await requirePage(ctx.db, ctx.user, input.id, "edit");
    if (page.locked) throw badRequest("This page is locked. Unlock it from the page menu to make changes.");
    const [revision] = await ctx.db.select().from(revisions).where(and(eq(revisions.id, input.revisionId), eq(revisions.pageId, input.id)));
    if (!revision) throw notFound("version");
    await ctx.docs.snapshot(page.id, ctx.user);
    await ctx.docs.replace(page.id, ctx.user, decodeDoc(revision.state));
  }),

  import: authed
    .input(
      z.object({
        parentId: z.uuid().nullable().default(null),
        section: sectionInput,
        files: z.array(z.object({ name: z.string().max(500), content: z.string().max(5_000_000) })).min(1).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.parentId) await requirePage(ctx.db, ctx.user, input.parentId, "edit");
      const target: { access: AccessMode; sectionId: string | null } = input.parentId ? { access: "inherit", sectionId: null } : await placeFor(ctx.db, ctx.user, input.section);
      const created: string[] = [];
      for (const file of input.files) {
        const name = file.name.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
        const place = { parentId: input.parentId, ...target };
        if (/\.csv$/i.test(file.name)) {
          created.push(await csvToDatabase(ctx.db, ctx.user, { ...place, title: name, csv: file.content }));
          continue;
        }
        const body = fromMarkdown(file.content);
        // A leading heading is the title, not part of the text.
        const first = body.content?.[0];
        let title = name;
        if (first?.type === "heading" && first.attrs?.level === 1) {
          title = (first.content ?? []).map((node) => node.text ?? "").join("") || name;
          body.content!.shift();
          if (!body.content!.length) body.content!.push({ type: "paragraph" });
        }
        const page = await ctx.db.transaction((tx) => createPage(tx, ctx.user, { ...place, title: title.slice(0, 1000), body }));
        created.push(page.id);
      }
      ctx.events.broadcast({ type: "tree" });
      if (input.parentId) ctx.events.broadcast({ type: "database", id: input.parentId });
      return { ids: created };
    }),
});
