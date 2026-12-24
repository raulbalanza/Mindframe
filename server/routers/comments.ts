import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { levelsFor, requirePage } from "../access.ts";
import { comments, notifications, pages } from "../db/index.ts";
import { badRequest, forbidden, notFound } from "../lib/errors.ts";
import { notify } from "../notify.ts";
import { authed, router, type Context } from "../trpc.ts";

const bodyInput = z.string().trim().min(1, "Write something first.").max(10_000);
const relativePosition = z.record(z.string(), z.unknown()).refine((value) => JSON.stringify(value).length < 2_000);

/** Mentions in comments are written as @[Name](user id). */
const mentioned = (body: string) => [...body.matchAll(/@\[[^\]]*\]\(([0-9a-f-]{36})\)/g)].map((match) => match[1]!);
const readable = (body: string) => body.replace(/@\[([^\]]*)\]\([0-9a-f-]{36}\)/g, "@$1").slice(0, 200);

async function requireComment(ctx: Context & { user: { id: string } }, id: string) {
  const [comment] = await ctx.db.select().from(comments).where(eq(comments.id, id));
  if (!comment) throw notFound("comment");
  return comment;
}

export const commentsRouter = router({
  list: authed.input(z.object({ pageId: z.uuid() })).query(async ({ ctx, input }) => {
    await requirePage(ctx.db, ctx.user, input.pageId, "view");
    const all = await ctx.db.select().from(comments).where(eq(comments.pageId, input.pageId)).orderBy(asc(comments.createdAt));
    return all
      .filter((comment) => !comment.threadId)
      .map((thread) => ({ ...thread, replies: all.filter((comment) => comment.threadId === thread.id) }));
  }),

  create: authed
    .input(
      z.object({
        pageId: z.uuid(),
        threadId: z.uuid().optional(),
        body: bodyInput,
        anchor: z.object({ from: relativePosition, to: relativePosition }).optional(),
        quote: z.string().max(1000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const page = await requirePage(ctx.db, ctx.user, input.pageId, "comment");
      const thread = input.threadId ? await requireComment(ctx, input.threadId) : null;
      if (thread && (thread.pageId !== page.id || thread.threadId)) throw notFound("discussion");
      const [comment] = await ctx.db
        .insert(comments)
        .values({ ...input, ...(thread ? { anchor: null, quote: null } : {}), authorId: ctx.user.id })
        .returning();
      if (thread?.resolvedAt) await ctx.db.update(comments).set({ resolvedAt: null, resolvedBy: null }).where(eq(comments.id, thread.id));
      ctx.events.broadcast({ type: "comments", id: page.id });

      const base = { actorId: ctx.user.id, pageId: page.id, commentId: comment!.id, excerpt: readable(input.body) };
      const named = new Set(mentioned(input.body));
      const participants = thread
        ? (await ctx.db.select({ authorId: comments.authorId }).from(comments).where(or(eq(comments.id, thread.id), eq(comments.threadId, thread.id)))).map((row) => row.authorId)
        : [page.createdBy];
      const others = new Set(participants.filter((userId): userId is string => !!userId && !named.has(userId)));
      await notify(ctx.db, ctx.events, [
        ...[...named].map((userId) => ({ ...base, userId, type: "mention" as const })),
        ...[...others].map((userId) => ({ ...base, userId, type: thread ? ("reply" as const) : ("comment" as const) })),
      ]);
      return { id: comment!.id };
    }),

  edit: authed.input(z.object({ id: z.uuid(), body: bodyInput })).mutation(async ({ ctx, input }) => {
    const comment = await requireComment(ctx, input.id);
    await requirePage(ctx.db, ctx.user, comment.pageId, "comment");
    if (comment.authorId !== ctx.user.id) throw forbidden("You can only edit your own comments.");
    await ctx.db.update(comments).set({ body: input.body, editedAt: new Date() }).where(eq(comments.id, comment.id));
    ctx.events.broadcast({ type: "comments", id: comment.pageId });
  }),

  resolve: authed.input(z.object({ id: z.uuid(), resolved: z.boolean() })).mutation(async ({ ctx, input }) => {
    const comment = await requireComment(ctx, input.id);
    await requirePage(ctx.db, ctx.user, comment.pageId, "comment");
    if (comment.threadId) throw badRequest("Only a whole discussion can be resolved.");
    await ctx.db
      .update(comments)
      .set({ resolvedAt: input.resolved ? new Date() : null, resolvedBy: input.resolved ? ctx.user.id : null })
      .where(eq(comments.id, comment.id));
    ctx.events.broadcast({ type: "comments", id: comment.pageId });
  }),

  delete: authed.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    const comment = await requireComment(ctx, input.id);
    const page = await requirePage(ctx.db, ctx.user, comment.pageId, "comment");
    if (comment.authorId !== ctx.user.id && page.level !== "full") throw forbidden("You can only delete your own comments.");
    await ctx.db.delete(comments).where(eq(comments.id, comment.id));
    ctx.events.broadcast({ type: "comments", id: comment.pageId });
  }),
});

export const notificationsRouter = router({
  list: authed.query(async ({ ctx }) => {
    const found = await ctx.db
      .select({ notification: notifications, title: pages.title, icon: pages.icon })
      .from(notifications)
      .innerJoin(pages, eq(pages.id, notifications.pageId))
      .where(and(eq(notifications.userId, ctx.user.id), isNull(pages.trashedAt)))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    // Access may have been taken away since.
    const levels = await levelsFor(ctx.db, ctx.user, found.map((row) => row.notification.pageId));
    return found
      .filter((row) => levels.has(row.notification.pageId))
      .map(({ notification: { dedupeKey: _key, userId: _user, ...notification }, title, icon }) => ({ ...notification, page: { title, icon } }));
  }),

  unread: authed.query(async ({ ctx }) => {
    const [row] = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .innerJoin(pages, eq(pages.id, notifications.pageId))
      .where(and(eq(notifications.userId, ctx.user.id), isNull(notifications.readAt), isNull(pages.trashedAt)));
    return row?.count ?? 0;
  }),

  markRead: authed.input(z.object({ ids: z.array(z.uuid()).max(500).optional() })).mutation(async ({ ctx, input }) => {
    await ctx.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, ctx.user.id), isNull(notifications.readAt), input.ids?.length ? inArray(notifications.id, input.ids) : undefined));
    ctx.events.toUser(ctx.user.id, { type: "notifications" });
  }),
});
