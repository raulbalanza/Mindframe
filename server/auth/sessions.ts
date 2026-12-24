import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import { sessions, users, type Db } from "../db/index.ts";
import type { Env } from "../env.ts";
import { hashToken, randomToken } from "../lib/crypto.ts";

export const SESSION_COOKIE = "mindframe_session";
const REFRESH_AFTER = 60 * 60 * 1000;

export type SessionUser = typeof users.$inferSelect;
export interface Session {
  id: string;
  user: SessionUser;
  idToken: string | null;
  method: "password" | "oidc";
}

const lifetime = (env: Env) => env.SESSION_DAYS * 24 * 60 * 60 * 1000;

function setCookie(env: Env, reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: env.APP_URL.startsWith("https:"),
    maxAge: lifetime(env) / 1000,
  });
}

export async function startSession(
  db: Db,
  env: Env,
  reply: FastifyReply,
  userId: string,
  details: { method: "password" | "oidc"; idToken?: string; userAgent?: string; ip?: string },
): Promise<void> {
  const token = randomToken();
  await db.insert(sessions).values({
    ...details,
    userAgent: details.userAgent?.slice(0, 500),
    tokenHash: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + lifetime(env)),
  });
  setCookie(env, reply, token);
}

export async function readSession(db: Db, env: Env, token: string | undefined, reply?: FastifyReply): Promise<Session | null> {
  if (!token) return null;
  const [found] = await db
    .select()
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date()), isNull(users.deactivatedAt)));
  if (!found) return null;
  // Using the app keeps the session alive.
  if (Date.now() - found.sessions.lastUsedAt.getTime() > REFRESH_AFTER) {
    const now = new Date();
    await db
      .update(sessions)
      .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + lifetime(env)) })
      .where(eq(sessions.id, found.sessions.id));
    await db.update(users).set({ lastSeenAt: now }).where(eq(users.id, found.users.id));
    if (reply) setCookie(env, reply, token);
  }
  return { id: found.sessions.id, user: found.users, idToken: found.sessions.idToken, method: found.sessions.method };
}

export function clearCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}
