import { and, desc, eq, gt, ne } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { consumeInvite, createWorkspace, findInvite, getWorkspace, SignInError } from "../auth/accounts.ts";
import { clearCookie, startSession } from "../auth/sessions.ts";
import { identities, passwordResets, sessions, users } from "../db/index.ts";
import { badRequest, forbidden } from "../lib/errors.ts";
import { hashPassword, hashToken, verifyPassword } from "../lib/crypto.ts";
import { authed, publicProcedure, router, type Context } from "../trpc.ts";
import { emailInput } from "../lib/inputs.ts";
import { sendReset } from "./members.ts";

const MINUTE = 60_000;

const nameInput = z.string().trim().min(1, "Enter a name.").max(100);
const passwordInput = z.string().min(10, "Use at least 10 characters for the password.").max(200);

function requirePasswords(ctx: Context) {
  if (!ctx.env.PASSWORD_LOGIN) throw forbidden(`Passwords are turned off. Sign in with ${ctx.env.OIDC_NAME}.`);
}

const signIn = (ctx: Context, userId: string) =>
  startSession(ctx.db, ctx.env, ctx.reply, userId, {
    method: "password",
    userAgent: ctx.req.headers["user-agent"],
    ip: ctx.req.ip,
  });

/** Turn a sign-in problem into an error the form can show. */
async function explain<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof SignInError) throw badRequest(error.message);
    throw error;
  }
}

export const authRouter = router({
  /** What the app needs to know before anything else, signed in or not. */
  status: publicProcedure.query(async ({ ctx }) => {
    const workspace = await getWorkspace(ctx.db);
    const { user } = ctx;
    return {
      needsSetup: !workspace,
      workspace: workspace && { name: workspace.name, icon: workspace.icon, iconFileId: workspace.iconFileId, openSignup: workspace.openSignup, privateSpace: workspace.privateSpace, favoriteSubpages: workspace.favoriteSubpages, archiveHierarchy: workspace.archiveHierarchy, colorScheme: workspace.colorScheme },
      passwordLogin: ctx.env.PASSWORD_LOGIN,
      oidc: ctx.oidc.enabled ? { name: ctx.env.OIDC_NAME } : null,
      canEmail: ctx.mailer.enabled,
      maxUploadMb: ctx.env.MAX_UPLOAD_MB,
      user: user && { id: user.id, name: user.name, email: user.email, role: user.role, avatarFileId: user.avatarFileId },
    };
  }),

  setup: publicProcedure
    .input(z.object({ workspaceName: z.string().trim().min(1, "Give the workspace a name.").max(100), name: nameInput, email: emailInput, password: passwordInput }))
    .mutation(async ({ ctx, input }) => {
      requirePasswords(ctx);
      const passwordHash = await hashPassword(input.password);
      const admin = await explain(createWorkspace(ctx.db, { ...input, passwordHash }));
      await signIn(ctx, admin.id);
    }),

  login: publicProcedure.input(z.object({ email: emailInput, password: z.string().max(200) })).mutation(async ({ ctx, input }) => {
    requirePasswords(ctx);
    ctx.limiter.hit(`login:ip:${ctx.req.ip}`, 50, 15 * MINUTE);
    ctx.limiter.hit(`login:email:${input.email}`, 10, 15 * MINUTE);
    const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email));
    if (!(await verifyPassword(input.password, user?.passwordHash)) || !user) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "That email and password do not match an account." });
    }
    if (user.deactivatedAt) throw forbidden("This account has been deactivated. Ask an administrator to turn it on again.");
    ctx.limiter.clear(`login:email:${input.email}`);
    await signIn(ctx, user.id);
  }),

  signup: publicProcedure.input(z.object({ name: nameInput, email: emailInput, password: passwordInput })).mutation(async ({ ctx, input }) => {
    requirePasswords(ctx);
    ctx.limiter.hit(`signup:${ctx.req.ip}`, 10, 60 * MINUTE);
    const workspace = await getWorkspace(ctx.db);
    if (!workspace?.openSignup) throw forbidden("You need an invitation to join this workspace.");
    const [user] = await ctx.db
      .insert(users)
      .values({ name: input.name, email: input.email, passwordHash: await hashPassword(input.password) })
      .onConflictDoNothing()
      .returning();
    if (!user) throw badRequest("There is already an account with this email address. Sign in instead.");
    ctx.events.broadcast({ type: "members" });
    await signIn(ctx, user.id);
  }),

  invitation: publicProcedure.input(z.object({ token: z.string().max(200) })).query(async ({ ctx, input }) => {
    const invite = await findInvite(ctx.db, { tokenHash: hashToken(input.token) });
    if (!invite) return null;
    const [inviter] = invite.invitedBy ? await ctx.db.select().from(users).where(eq(users.id, invite.invitedBy)) : [];
    return { email: invite.email, role: invite.role, invitedBy: inviter?.name ?? null };
  }),

  acceptInvitation: publicProcedure
    .input(z.object({ token: z.string().max(200), name: nameInput, password: passwordInput }))
    .mutation(async ({ ctx, input }) => {
      requirePasswords(ctx);
      const invite = await findInvite(ctx.db, { tokenHash: hashToken(input.token) });
      if (!invite) throw badRequest("This invitation is no longer valid. Ask for a new one.");
      const passwordHash = await hashPassword(input.password);
      const user = await explain(consumeInvite(ctx.db, invite, { name: input.name, passwordHash }));
      ctx.events.broadcast({ type: "members" });
      await signIn(ctx, user.id);
    }),

  requestReset: publicProcedure.input(z.object({ email: emailInput })).mutation(async ({ ctx, input }) => {
    requirePasswords(ctx);
    ctx.limiter.hit(`reset:ip:${ctx.req.ip}`, 10, 60 * MINUTE);
    ctx.limiter.hit(`reset:email:${input.email}`, 3, 60 * MINUTE);
    const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email));
    // The answer is the same either way, so this does not reveal who has an account.
    if (user && !user.deactivatedAt && ctx.mailer.enabled) void sendReset(ctx, user).catch((error) => ctx.req.log.error(error));
  }),

  resetPassword: publicProcedure.input(z.object({ token: z.string().max(200), password: passwordInput })).mutation(async ({ ctx, input }) => {
    requirePasswords(ctx);
    const passwordHash = await hashPassword(input.password);
    const user = await ctx.db.transaction(async (tx) => {
      const [reset] = await tx
        .delete(passwordResets)
        .where(and(eq(passwordResets.tokenHash, hashToken(input.token)), gt(passwordResets.expiresAt, new Date())))
        .returning();
      if (!reset) throw badRequest("This link is no longer valid. Ask for a new one.");
      await tx.delete(passwordResets).where(eq(passwordResets.userId, reset.userId));
      await tx.delete(sessions).where(eq(sessions.userId, reset.userId));
      const [updated] = await tx.update(users).set({ passwordHash }).where(eq(users.id, reset.userId)).returning();
      return updated!;
    });
    ctx.events.disconnect((who) => who.userId === user.id);
    ctx.docs.disconnect((who) => who.user.id === user.id);
    if (user.deactivatedAt) throw forbidden("This account has been deactivated.");
    await signIn(ctx, user.id);
  }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    clearCookie(ctx.reply);
    if (!ctx.session) return { redirect: null };
    const { id, idToken } = ctx.session;
    await ctx.db.delete(sessions).where(eq(sessions.id, id));
    ctx.events.disconnect((who) => who.sessionId === id);
    ctx.docs.disconnect((who) => who.sessionId === id);
    return { redirect: await ctx.oidc.signOutUrl(idToken) };
  }),

  account: authed.query(async ({ ctx }) => {
    const [linked, active] = await Promise.all([
      ctx.db.select().from(identities).where(eq(identities.userId, ctx.user.id)),
      ctx.db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, ctx.user.id), gt(sessions.expiresAt, new Date())))
        .orderBy(desc(sessions.lastUsedAt)),
    ]);
    return {
      hasPassword: Boolean(ctx.user.passwordHash),
      connected: linked.some((identity) => identity.issuer),
      sessions: active.map((session) => ({
        id: session.id,
        userAgent: session.userAgent,
        ip: session.ip,
        method: session.method,
        lastUsedAt: session.lastUsedAt,
        current: session.id === ctx.session.id,
      })),
    };
  }),

  updateProfile: authed
    .input(z.object({ name: nameInput.optional(), avatarFileId: z.uuid().nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (input.name === undefined && input.avatarFileId === undefined) return;
      await ctx.db.update(users).set(input).where(eq(users.id, ctx.user.id));
      ctx.events.broadcast({ type: "members" });
    }),

  changePassword: authed
    .input(z.object({ current: z.string().max(200).optional(), next: passwordInput }))
    .mutation(async ({ ctx, input }) => {
      requirePasswords(ctx);
      ctx.limiter.hit(`password:${ctx.user.id}`, 10, 15 * MINUTE);
      if (ctx.user.passwordHash && !(await verifyPassword(input.current ?? "", ctx.user.passwordHash))) {
        throw badRequest("The current password is not right.");
      }
      await ctx.db.update(users).set({ passwordHash: await hashPassword(input.next) }).where(eq(users.id, ctx.user.id));
      await ctx.db.delete(sessions).where(and(eq(sessions.userId, ctx.user.id), ne(sessions.id, ctx.session.id)));
      ctx.events.disconnect((who) => who.userId === ctx.user.id && who.sessionId !== ctx.session.id);
      ctx.docs.disconnect((who) => who.user.id === ctx.user.id && who.sessionId !== ctx.session.id);
    }),

  disconnectOidc: authed.mutation(async ({ ctx }) => {
    if (!ctx.user.passwordHash || !ctx.env.PASSWORD_LOGIN) throw badRequest("Set a password first, or you could not sign in any more.");
    await ctx.db.delete(identities).where(eq(identities.userId, ctx.user.id));
  }),

  revokeSession: authed.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(sessions).where(and(eq(sessions.id, input.id), eq(sessions.userId, ctx.user.id)));
    ctx.events.disconnect((who) => who.sessionId === input.id);
    ctx.docs.disconnect((who) => who.sessionId === input.id);
  }),
});
