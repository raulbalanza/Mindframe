import { initTRPC, TRPCError } from "@trpc/server";
import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import { ZodError } from "zod";
import type { App } from "./app.ts";
import { readSession, SESSION_COOKIE } from "./auth/sessions.ts";
import { forbidden } from "./lib/errors.ts";

export async function createContext(app: App, { req, res }: Pick<CreateFastifyContextOptions, "req" | "res">) {
  const session = await readSession(app.db, app.env, req.cookies[SESSION_COOKIE], res);
  return { ...app, req, reply: res, session, user: session?.user ?? null };
}
export type Context = Awaited<ReturnType<typeof createContext>>;

const t = initTRPC.context<Context>().create({
  errorFormatter: ({ shape, error }) => {
    if (error.cause instanceof ZodError) return { ...shape, message: error.cause.issues[0]?.message ?? "That input is not valid." };
    // Do not leak internals; the server log has the details.
    if (error.code === "INTERNAL_SERVER_ERROR") return { ...shape, message: "Something went wrong on the server. Try again." };
    return shape;
  },
});

export const router = t.router;
export const publicProcedure = t.procedure;
export const createCaller = t.createCallerFactory;

/** Any signed-in person, guests included. */
export const authed = t.procedure.use(({ ctx, next }) => {
  if (!ctx.session || !ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to continue." });
  return next({ ctx: { ...ctx, session: ctx.session, user: ctx.user } });
});
export const memberOnly = authed.use(({ ctx, next }) => {
  if (ctx.user.role === "guest") throw forbidden("Guests cannot do that.");
  return next();
});
export const adminOnly = authed.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") throw forbidden("Only administrators can do that.");
  return next();
});
