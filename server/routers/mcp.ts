import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { MCP_ACCESS } from "../../shared/access.ts";
import { getWorkspace } from "../auth/accounts.ts";
import { mcpKeys, sections, workspace } from "../db/index.ts";
import { hashToken, randomToken } from "../lib/crypto.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { findSection, loadSections } from "../sections.ts";
import { adminOnly, authed, router } from "../trpc.ts";

const access = z.enum(MCP_ACCESS);

export const mcpRouter = router({
  settings: adminOnly.query(async ({ ctx }) => {
    const [found, all] = await Promise.all([getWorkspace(ctx.db), loadSections(ctx.db)]);
    return { url: `${ctx.env.APP_URL}/mcp`, on: found?.mcpEnabled ?? false, sections: all.map(({ id, name, mcpAccess }) => ({ id, name, access: mcpAccess })) };
  }),

  /** Keys stay when this is turned off, and work again afterwards. */
  setEnabled: adminOnly.input(z.object({ on: z.boolean() })).mutation(async ({ ctx, input }) => {
    await ctx.db.update(workspace).set({ mcpEnabled: input.on });
    ctx.events.broadcast({ type: "sections" });
  }),

  setAccess: adminOnly.input(z.object({ id: z.uuid(), access })).mutation(async ({ ctx, input }) => {
    await findSection(ctx.db, input.id);
    await ctx.db.update(sections).set({ mcpAccess: input.access }).where(eq(sections.id, input.id));
    ctx.events.broadcast({ type: "sections" });
  }),

  /** The person's own keys, and what apps may do in the sections they see. */
  keys: authed.query(async ({ ctx }) => {
    const [found, all, keys] = await Promise.all([
      getWorkspace(ctx.db),
      loadSections(ctx.db),
      ctx.db
        .select({ id: mcpKeys.id, name: mcpKeys.name, privateAccess: mcpKeys.privateAccess, createdAt: mcpKeys.createdAt, lastUsedAt: mcpKeys.lastUsedAt })
        .from(mcpKeys)
        .where(eq(mcpKeys.userId, ctx.user.id))
        .orderBy(desc(mcpKeys.createdAt)),
    ]);
    const open = ctx.user.role === "guest" ? [] : all.filter((section) => section.mcpAccess !== "none");
    return { url: `${ctx.env.APP_URL}/mcp`, on: found?.mcpEnabled ?? false, sections: open.map(({ name, mcpAccess }) => ({ name, access: mcpAccess })), keys };
  }),

  /** This is the only time that the key can be seen. */
  createKey: authed.input(z.object({ name: z.string().trim().min(1, "Give the key a name.").max(100), privateAccess: access.default("none") })).mutation(async ({ ctx, input }) => {
    if (!(await getWorkspace(ctx.db))?.mcpEnabled) throw badRequest("The MCP server is turned off. An administrator can turn it on in the workspace settings.");
    const key = `mf_${randomToken()}`;
    const [created] = await ctx.db.insert(mcpKeys).values({ ...input, userId: ctx.user.id, tokenHash: hashToken(key) }).returning({ id: mcpKeys.id });
    return { id: created!.id, key };
  }),

  updateKey: authed.input(z.object({ id: z.uuid(), privateAccess: access })).mutation(async ({ ctx, input }) => {
    const changed = await ctx.db.update(mcpKeys).set({ privateAccess: input.privateAccess }).where(and(eq(mcpKeys.id, input.id), eq(mcpKeys.userId, ctx.user.id))).returning({ id: mcpKeys.id });
    if (!changed.length) throw notFound("key");
  }),

  removeKey: authed.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(mcpKeys).where(and(eq(mcpKeys.id, input.id), eq(mcpKeys.userId, ctx.user.id)));
  }),
});
