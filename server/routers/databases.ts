import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  COMPUTED_TYPES,
  convertValue,
  DEFAULT_STATUS_OPTIONS,
  optionsFromValues,
  parseValue,
  PROPERTY_TYPES,
  propertyConfigSchema,
  VIEW_TYPES,
  viewConfigSchema,
  type PropertyValue,
  type Row,
} from "../../shared/database.ts";
import { byPosition, keyBetween } from "../../shared/order.ts";
import { levelsFor, requirePage, type Actor, type PageRow } from "../access.ts";
import { databaseProperties, databaseViews, pages, type Db } from "../db/index.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { notify } from "../notify.ts";
import { loadDatabase } from "../pages.ts";
import { authed, router } from "../trpc.ts";

const nameInput = z.string().trim().min(1, "Enter a name.").max(200);

const toRow = (page: PageRow): Row => ({
  id: page.id,
  title: page.title,
  icon: page.icon,
  cover: page.cover,
  position: page.position,
  properties: page.properties,
  createdAt: page.createdAt.toISOString(),
  createdBy: page.createdBy,
  updatedAt: page.updatedAt.toISOString(),
  updatedBy: page.updatedBy,
});

export async function loadRows(db: Db, databaseId: string, keep: (page: PageRow) => boolean | Promise<boolean>): Promise<Row[]> {
  // In an archived database, the rows that were archived with it are still its rows.
  const isShown = or(isNull(pages.archivedAt), sql`${pages.archiveRootId} = (select d.archive_root_id from pages d where d.id = ${databaseId})`);
  const found = await db.select().from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.trashedAt), isShown));
  const kept: PageRow[] = [];
  for (const page of found) if (await keep(page)) kept.push(page);
  return kept.sort(byPosition).map(toRow);
}

async function requireDatabase(db: Db, actor: Actor, id: string, level: "view" | "edit") {
  const page = await requirePage(db, actor, id, level);
  if (page.kind !== "database") throw notFound("database");
  if (level === "edit" && page.locked) throw badRequest("This database is locked. Unlock it from the page menu to make changes.");
  return page;
}

async function requireProperty(db: Db, actor: Actor, id: string) {
  const [property] = await db.select().from(databaseProperties).where(eq(databaseProperties.id, id));
  if (!property) throw notFound("property");
  await requireDatabase(db, actor, property.databaseId, "edit");
  return property;
}

async function requireView(db: Db, actor: Actor, id: string) {
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, id));
  if (!view) throw notFound("view");
  await requireDatabase(db, actor, view.databaseId, "edit");
  return view;
}

/** The position after a given entry; first when null. */
function placeAfter(entries: { id: string; position: string }[], movingId: string, afterId: string | null): string {
  const others = entries.filter((entry) => entry.id !== movingId).sort(byPosition);
  const index = afterId === null ? -1 : others.findIndex((entry) => entry.id === afterId);
  return keyBetween(others[index]?.position, others[index + 1]?.position);
}

export const databasesRouter = router({
  get: authed.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const page = await requireDatabase(ctx.db, ctx.user, input.id, "view");
    const { properties, views } = await loadDatabase(ctx.db, page.id);
    const restricted = await ctx.db
      .select({ id: pages.id })
      .from(pages)
      .where(and(eq(pages.parentId, page.id), eq(pages.access, "private")));
    const allowed = await levelsFor(ctx.db, ctx.user, restricted.map((row) => row.id));
    const all = await loadRows(ctx.db, page.id, (row) => row.access !== "private" || allowed.has(row.id));

    const relations = properties.filter((property) => property.type === "relation").map((property) => property.id);
    const relatedIds = [...new Set(all.flatMap((row) => relations.flatMap((id) => (row.properties[id] as string[] | null) ?? [])))];
    const levels = await levelsFor(ctx.db, ctx.user, relatedIds);
    const related = levels.size
      ? await ctx.db
          .select({ id: pages.id, title: pages.title, icon: pages.icon })
          .from(pages)
          .where(and(inArray(pages.id, [...levels.keys()]), isNull(pages.trashedAt)))
      : [];
    return { id: page.id, title: page.title, icon: page.icon, locked: page.locked, level: page.archivedAt ? ("view" as const) : page.level, properties, views, rows: all, related };
  }),

  /** Databases a relation can point to. */
  list: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon })
      .from(pages)
      .where(and(eq(pages.kind, "database"), isNull(pages.trashedAt), isNull(pages.archivedAt), eq(pages.isTemplate, false)))
      .orderBy(pages.title);
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => levels.has(page.id));
  }),

  rowTitles: authed.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    await requireDatabase(ctx.db, ctx.user, input.id, "view");
    const found = await ctx.db
      .select({ id: pages.id, title: pages.title, icon: pages.icon })
      .from(pages)
      .where(and(eq(pages.parentId, input.id), isNull(pages.trashedAt), isNull(pages.archivedAt)))
      .orderBy(pages.title);
    const levels = await levelsFor(ctx.db, ctx.user, found.map((page) => page.id));
    return found.filter((page) => levels.has(page.id));
  }),

  setValue: authed.input(z.object({ rowId: z.uuid(), propertyId: z.uuid(), value: z.unknown() })).mutation(async ({ ctx, input }) => {
    const row = await requirePage(ctx.db, ctx.user, input.rowId, "edit");
    if (row.locked) throw badRequest("This page is locked. Unlock it from the page menu to make changes.");
    const [property] = await ctx.db.select().from(databaseProperties).where(eq(databaseProperties.id, input.propertyId));
    if (!property || property.databaseId !== row.parentId) throw notFound("property");
    let value: PropertyValue;
    try {
      value = parseValue(property, input.value);
    } catch (error) {
      throw badRequest((error as Error).message);
    }
    // Merging in the database keeps two people editing different cells from undoing each other.
    const properties =
      value === null
        ? sql`${pages.properties} - ${property.id}::text`
        : sql`${pages.properties} || ${JSON.stringify({ [property.id]: value })}::jsonb`;
    await ctx.db.update(pages).set({ properties, updatedAt: new Date(), updatedBy: ctx.user.id }).where(eq(pages.id, row.id));
    ctx.events.broadcast({ type: "database", id: property.databaseId }, { type: "page", id: row.id });
    if (property.type === "person" && Array.isArray(value)) {
      const before = new Set((row.properties[property.id] as string[] | null) ?? []);
      await notify(
        ctx.db,
        ctx.events,
        value.filter((userId) => !before.has(userId)).map((userId) => ({ userId, actorId: ctx.user.id, type: "assigned", pageId: row.id, excerpt: property.name })),
      );
    }
  }),

  addProperty: authed
    .input(z.object({ databaseId: z.uuid(), name: nameInput, type: z.enum(PROPERTY_TYPES), config: propertyConfigSchema.optional() }))
    .mutation(async ({ ctx, input }) => {
      await requireDatabase(ctx.db, ctx.user, input.databaseId, "edit");
      const existing = await ctx.db.select().from(databaseProperties).where(eq(databaseProperties.databaseId, input.databaseId));
      if (existing.length >= 200) throw badRequest("A database can have up to 200 properties.");
      const config = { ...(input.type === "status" ? { options: DEFAULT_STATUS_OPTIONS } : {}), ...input.config };
      const [property] = await ctx.db
        .insert(databaseProperties)
        .values({ ...input, config, position: keyBetween(existing.sort(byPosition).at(-1)?.position, null) })
        .returning();
      ctx.events.broadcast({ type: "database", id: input.databaseId });
      return property!;
    }),

  updateProperty: authed
    .input(z.object({ id: z.uuid(), name: nameInput.optional(), type: z.enum(PROPERTY_TYPES).optional(), config: propertyConfigSchema.optional() }))
    .mutation(async ({ ctx, input }) => {
      const property = await requireProperty(ctx.db, ctx.user, input.id);
      const type = input.type ?? property.type;
      let config = input.config ? { ...property.config, ...input.config } : property.config;
      await ctx.db.transaction(async (tx) => {
        if (type !== property.type && !COMPUTED_TYPES.includes(type)) {
          const holders = await tx
            .select({ id: pages.id, properties: pages.properties })
            .from(pages)
            .where(and(eq(pages.parentId, property.databaseId), sql`${pages.properties} ? ${property.id}::text`));
          const choice = type === "select" || type === "multi_select";
          if (type === "status") config = { ...config, options: DEFAULT_STATUS_OPTIONS };
          else if (choice && !config.options?.length) {
            config = { ...config, options: optionsFromValues(holders.map((row) => row.properties[property.id]).filter((value) => typeof value === "string")) };
          }
          for (const row of holders) {
            const { [property.id]: current, ...rest } = row.properties;
            const value = convertValue(current ?? null, property, { type, config });
            await tx.update(pages).set({ properties: value === null ? rest : { ...rest, [property.id]: value } }).where(eq(pages.id, row.id));
          }
        }
        await tx.update(databaseProperties).set({ name: input.name ?? property.name, type, config }).where(eq(databaseProperties.id, property.id));
      });
      ctx.events.broadcast({ type: "database", id: property.databaseId });
    }),

  moveProperty: authed.input(z.object({ id: z.uuid(), afterId: z.uuid().nullable() })).mutation(async ({ ctx, input }) => {
    const property = await requireProperty(ctx.db, ctx.user, input.id);
    const { properties } = await loadDatabase(ctx.db, property.databaseId);
    await ctx.db.update(databaseProperties).set({ position: placeAfter(properties, input.id, input.afterId) }).where(eq(databaseProperties.id, input.id));
    ctx.events.broadcast({ type: "database", id: property.databaseId });
  }),

  deleteProperty: authed.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    const property = await requireProperty(ctx.db, ctx.user, input.id);
    await ctx.db.transaction(async (tx) => {
      await tx.delete(databaseProperties).where(eq(databaseProperties.id, property.id));
      await tx.update(pages).set({ properties: sql`${pages.properties} - ${property.id}::text` }).where(eq(pages.parentId, property.databaseId));
    });
    ctx.events.broadcast({ type: "database", id: property.databaseId });
  }),

  addView: authed
    .input(z.object({ databaseId: z.uuid(), name: nameInput, type: z.enum(VIEW_TYPES), config: viewConfigSchema.optional() }))
    .mutation(async ({ ctx, input }) => {
      await requireDatabase(ctx.db, ctx.user, input.databaseId, "edit");
      const { properties, views } = await loadDatabase(ctx.db, input.databaseId);
      const config = { ...input.config };
      if (input.type === "board" && !config.groupBy) {
        config.groupBy = (properties.find((p) => p.type === "status") ?? properties.find((p) => p.type === "select"))?.id ?? null;
      }
      if (input.type === "calendar" && !config.dateBy) config.dateBy = properties.find((p) => p.type === "date")?.id ?? null;
      const [view] = await ctx.db
        .insert(databaseViews)
        .values({ ...input, config, position: keyBetween(views.at(-1)?.position, null) })
        .returning();
      ctx.events.broadcast({ type: "database", id: input.databaseId });
      return view!;
    }),

  updateView: authed
    .input(z.object({ id: z.uuid(), name: nameInput.optional(), type: z.enum(VIEW_TYPES).optional(), config: viewConfigSchema.optional() }))
    .mutation(async ({ ctx, input }) => {
      const view = await requireView(ctx.db, ctx.user, input.id);
      await ctx.db
        .update(databaseViews)
        .set({
          name: input.name ?? view.name,
          type: input.type ?? view.type,
          // Only the keys that were sent change, so two settings can be edited side by side.
          config: input.config ? sql`${databaseViews.config} || ${JSON.stringify(input.config)}::jsonb` : view.config,
        })
        .where(eq(databaseViews.id, view.id));
      ctx.events.broadcast({ type: "database", id: view.databaseId });
    }),

  moveView: authed.input(z.object({ id: z.uuid(), afterId: z.uuid().nullable() })).mutation(async ({ ctx, input }) => {
    const view = await requireView(ctx.db, ctx.user, input.id);
    const { views } = await loadDatabase(ctx.db, view.databaseId);
    await ctx.db.update(databaseViews).set({ position: placeAfter(views, input.id, input.afterId) }).where(eq(databaseViews.id, input.id));
    ctx.events.broadcast({ type: "database", id: view.databaseId });
  }),

  deleteView: authed.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    const view = await requireView(ctx.db, ctx.user, input.id);
    const { views } = await loadDatabase(ctx.db, view.databaseId);
    if (views.length <= 1) throw badRequest("A database needs at least one view.");
    await ctx.db.delete(databaseViews).where(eq(databaseViews.id, view.id));
    ctx.events.broadcast({ type: "database", id: view.databaseId });
  }),
});
