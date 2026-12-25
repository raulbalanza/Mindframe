import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { LEVELS, ROLES, type Level, type Role } from "../../shared/access.ts";
import { SCHEMES } from "../../shared/colors.ts";
import { requirePage } from "../access.ts";
import { countActiveAdmins, getWorkspace, type UserRow } from "../auth/accounts.ts";
import { files, invites, passwordResets, sessions, users, workspace } from "../db/index.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { hashToken, randomToken } from "../lib/crypto.ts";
import { adminOnly, authed, memberOnly, router, type Context } from "../trpc.ts";
import { emailInput } from "../lib/inputs.ts";

const DAY = 24 * 60 * 60 * 1000;

async function createReset(ctx: Context, userId: string): Promise<string> {
  const token = randomToken();
  await ctx.db.insert(passwordResets).values({ tokenHash: hashToken(token), userId, expiresAt: new Date(Date.now() + DAY) });
  return `${ctx.env.APP_URL}/reset/${token}`;
}

export async function sendReset(ctx: Context, user: UserRow): Promise<string> {
  const link = await createReset(ctx, user.id);
  await ctx.mailer.send({
    to: user.email,
    subject: "Set a new password for Mindframe",
    text: `Hello ${user.name},\n\nOpen this link to choose a new password. It works once and expires in 24 hours.\n\n${link}\n\nIf you did not ask for this, you can ignore this message.`,
  });
  return link;
}

/** Invite somebody and return the link, which also works without a mail server. */
export async function inviteByEmail(
  ctx: Context & { user: UserRow },
  input: { email: string; role: Role; pageId?: string; pageLevel?: Level },
): Promise<{ link: string; emailed: boolean }> {
  const [existing] = await ctx.db.select().from(users).where(eq(users.email, input.email));
  if (existing) throw badRequest("There is already an account with this email address.");
  const token = randomToken();
  const values = { ...input, tokenHash: hashToken(token), invitedBy: ctx.user.id, expiresAt: new Date(Date.now() + 14 * DAY) };
  await ctx.db.insert(invites).values(values).onConflictDoUpdate({ target: invites.email, set: values });
  const link = `${ctx.env.APP_URL}/invite/${token}`;
  const name = (await getWorkspace(ctx.db))?.name ?? "Mindframe";
  const emailed = await ctx.mailer.send({
    to: input.email,
    subject: `${ctx.user.name} invited you to ${name}`,
    text: `${ctx.user.name} invited you to join ${name} on Mindframe.\n\nOpen this link to get started. It expires in 14 days.\n\n${link}`,
  });
  return { link, emailed };
}

export const membersRouter = router({
  list: authed.query(async ({ ctx }) => {
    const everyone = await ctx.db.select().from(users).orderBy(asc(users.name));
    const guest = ctx.user.role === "guest";
    return everyone.map((user) => ({
      id: user.id,
      name: user.name,
      email: guest && user.id !== ctx.user.id ? null : user.email,
      role: user.role,
      avatarFileId: user.avatarFileId,
      deactivated: Boolean(user.deactivatedAt),
      lastSeenAt: ctx.user.role === "admin" ? user.lastSeenAt : null,
    }));
  }),

  invitations: adminOnly.query(({ ctx }) =>
    ctx.db
      .select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt })
      .from(invites)
      .where(gt(invites.expiresAt, new Date()))
      .orderBy(desc(invites.createdAt)),
  ),

  invite: adminOnly
    .input(z.object({ email: emailInput, role: z.enum(ROLES) }))
    .mutation(({ ctx, input }) => inviteByEmail(ctx, input)),

  /** Members can bring in a guest for one page. */
  inviteGuest: memberOnly
    .input(z.object({ email: emailInput, pageId: z.uuid(), level: z.enum(LEVELS) }))
    .mutation(async ({ ctx, input }) => {
      await requirePage(ctx.db, ctx.user, input.pageId, "full");
      return inviteByEmail(ctx, { email: input.email, role: "guest", pageId: input.pageId, pageLevel: input.level });
    }),

  revokeInvitation: adminOnly.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(invites).where(eq(invites.id, input.id));
  }),

  update: adminOnly
    .input(z.object({ id: z.uuid(), role: z.enum(ROLES).optional(), deactivated: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const [user] = await ctx.db.select().from(users).where(eq(users.id, input.id));
      if (!user) throw notFound("person");
      const losesAdmin = user.role === "admin" && !user.deactivatedAt && (input.deactivated || (input.role && input.role !== "admin"));
      if (losesAdmin && (await countActiveAdmins(ctx.db)) <= 1) throw badRequest("The workspace needs at least one administrator.");
      await ctx.db
        .update(users)
        .set({
          role: input.role ?? user.role,
          deactivatedAt: input.deactivated === undefined ? user.deactivatedAt : input.deactivated ? new Date() : null,
        })
        .where(eq(users.id, user.id));
      if (input.deactivated) await ctx.db.delete(sessions).where(eq(sessions.userId, user.id));
      // Reconnecting picks up the new permissions, or fails when deactivated.
      ctx.events.disconnect((who) => who.userId === user.id);
      ctx.docs.disconnect((who) => who.user.id === user.id);
      ctx.events.broadcast({ type: "members" });
    }),

  /** For when there is no mail server, or the message did not arrive. */
  resetLink: adminOnly.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    if (!ctx.env.PASSWORD_LOGIN) throw badRequest("Passwords are turned off.");
    const [user] = await ctx.db.select().from(users).where(eq(users.id, input.id));
    if (!user) throw notFound("person");
    return { link: await createReset(ctx, user.id) };
  }),

  updateWorkspace: adminOnly
    .input(z.object({ name: z.string().trim().min(1).max(100).optional(), icon: z.string().max(16).nullable().optional(), iconFileId: z.uuid().optional(), openSignup: z.boolean().optional(), privateSpace: z.boolean().optional(), favoriteSubpages: z.boolean().optional(), archiveHierarchy: z.boolean().optional(), colorScheme: z.enum(SCHEMES).optional() }))
    .mutation(async ({ ctx, input }) => {
      if (input.iconFileId) {
        // Not one from a page: people who cannot open that page would not see the icon.
        const [file] = await ctx.db.select().from(files).where(and(eq(files.id, input.iconFileId), isNull(files.pageId)));
        if (!file) throw badRequest("This picture is not there any more. Upload it again.");
      }
      // A picture replaces the emoji, and the other way round. Without both, it is the logo.
      const icon = input.iconFileId ? { icon: null } : input.icon !== undefined ? { iconFileId: null } : {};
      if (Object.keys(input).length) await ctx.db.update(workspace).set({ ...input, ...icon });
      ctx.events.broadcast({ type: "workspace" });
    }),
});
