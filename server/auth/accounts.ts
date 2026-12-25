import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Role } from "../../shared/access.ts";
import { keyBetween } from "../../shared/order.ts";
import { identities, invites, pageGrants, sections, sessions, users, workspace, type Db } from "../db/index.ts";
import type { Env } from "../env.ts";
import { seedWorkspace } from "../seed.ts";

export type UserRow = typeof users.$inferSelect;

/** A problem the person signing in should read. */
export class SignInError extends Error {}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export async function getWorkspace(db: Db) {
  const [row] = await db.select().from(workspace);
  return row ?? null;
}

/** Create the workspace and its first admin. Fails when somebody else was faster. */
export async function createWorkspace(
  db: Db,
  input: { workspaceName: string; name: string; email: string; passwordHash?: string },
): Promise<UserRow> {
  return db.transaction(async (tx) => {
    const created = await tx.insert(workspace).values({ id: 1, name: input.workspaceName }).onConflictDoNothing().returning();
    if (!created.length) throw new SignInError("This workspace has already been set up. Sign in instead.");
    const [admin] = await tx
      .insert(users)
      .values({
        email: normalizeEmail(input.email),
        // Whoever installs Mindframe vouches for their own address.
        emailVerified: true,
        name: input.name,
        role: "admin",
        passwordHash: input.passwordHash,
      })
      .returning();
    const [section] = await tx.insert(sections).values({ name: "Workspace", position: keyBetween(null, null) }).returning();
    await seedWorkspace(tx, admin!, section!.id);
    return admin!;
  });
}

export async function findInvite(db: Db, where: { tokenHash: string } | { email: string }) {
  const match = "tokenHash" in where ? eq(invites.tokenHash, where.tokenHash) : eq(invites.email, where.email);
  const [invite] = await db
    .select()
    .from(invites)
    .where(and(match, gt(invites.expiresAt, new Date())));
  return invite ?? null;
}

export async function consumeInvite(
  db: Db,
  invite: typeof invites.$inferSelect,
  person: { name: string; passwordHash?: string },
): Promise<UserRow> {
  return db.transaction(async (tx) => {
    const removed = await tx.delete(invites).where(eq(invites.id, invite.id)).returning();
    if (!removed.length) throw new SignInError("This invitation has already been used.");
    const [user] = await tx
      .insert(users)
      .values({ email: invite.email, emailVerified: true, role: invite.role, ...person })
      .onConflictDoNothing()
      .returning();
    if (!user) throw new SignInError("There is already an account with this email address. Sign in instead.");
    if (invite.pageId && invite.pageLevel) {
      await tx.insert(pageGrants).values({ pageId: invite.pageId, userId: user.id, level: invite.pageLevel }).onConflictDoNothing();
    }
    return user;
  });
}

export async function countActiveAdmins(db: Db): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
  return row?.count ?? 0;
}

export interface OidcClaims {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  /** The values of the configured role claim. */
  roles: string[];
}

/** Read a claim such as "groups" or "realm_access.roles". */
export function readClaim(claims: Record<string, unknown>, path: string | undefined): string[] {
  if (!path) return [];
  let value: unknown = claims[path];
  if (value === undefined) {
    value = path.split(".").reduce<unknown>((current, key) => {
      return current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined;
    }, claims);
  }
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** Find or create the account for somebody the identity provider vouches for. */
export async function resolveOidcUser(db: Db, env: Env, claims: OidcClaims): Promise<UserRow> {
  // Keycloak prefixes group names with a slash when it sends full paths.
  const held = new Set(claims.roles.flatMap((role) => [role, role.replace(/^\//, "")]));
  if (env.OIDC_REQUIRED_VALUES.length && !env.OIDC_REQUIRED_VALUES.some((value) => held.has(value))) {
    throw new SignInError(`Your ${env.OIDC_NAME} account is not allowed to use this workspace. Ask an administrator for access.`);
  }
  const user = await findOrCreate(db, env, claims);
  if (user.deactivatedAt) throw new SignInError("This account has been deactivated. Ask an administrator to turn it on again.");
  return syncRole(db, env, user, held);
}

async function findOrCreate(db: Db, env: Env, claims: OidcClaims): Promise<UserRow> {
  const [known] = await db
    .select({ user: users })
    .from(identities)
    .innerJoin(users, eq(users.id, identities.userId))
    .where(and(eq(identities.issuer, claims.issuer), eq(identities.subject, claims.subject)));
  if (known) return known.user;

  if (!claims.email) throw new SignInError(`Your ${env.OIDC_NAME} account has no email address, and Mindframe needs one.`);
  const email = normalizeEmail(claims.email);
  const verified = claims.emailVerified || env.OIDC_TRUST_EMAIL;
  const name = claims.name?.trim() || email.split("@")[0]!;
  const link = (tx: Db, userId: string) => tx.insert(identities).values({ issuer: claims.issuer, subject: claims.subject, userId });

  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    // Without proof of ownership, anybody could take over an account by typing its address at the provider.
    if (!verified) {
      throw new SignInError(
        `There is already an account for ${email}, and ${env.OIDC_NAME} has not verified that address. Sign in with your password, then connect ${env.OIDC_NAME} in Settings.`,
      );
    }
    return db.transaction(async (tx) => {
      await link(tx, existing.id);
      if (existing.emailVerified) return existing;
      // Somebody registered this address without proving it was theirs. Now that
      // the owner is here, the old password and its sessions must not live on.
      await tx.delete(sessions).where(eq(sessions.userId, existing.id));
      const [claimed] = await tx
        .update(users)
        .set({ emailVerified: true, passwordHash: null })
        .where(eq(users.id, existing.id))
        .returning();
      return claimed!;
    });
  }

  if (!(await getWorkspace(db))) {
    const admin = await createWorkspace(db, { workspaceName: "Mindframe", name, email });
    await link(db, admin.id);
    return admin;
  }

  const invite = verified ? await findInvite(db, { email }) : null;
  if (invite) {
    const user = await consumeInvite(db, invite, { name });
    await link(db, user.id);
    return user;
  }

  if (!env.OIDC_AUTO_PROVISION) throw new SignInError("You need an invitation to join this workspace. Ask an administrator for one.");
  const domain = email.split("@")[1] ?? "";
  if (env.OIDC_ALLOWED_DOMAINS.length && (!verified || !env.OIDC_ALLOWED_DOMAINS.includes(domain))) {
    throw new SignInError(`People with an address at ${domain} cannot join this workspace. Ask an administrator for an invitation.`);
  }
  return db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ email, emailVerified: verified, name, role: "member" }).returning();
    await link(tx, user!.id);
    return user!;
  });
}

/** With a role claim configured, the identity provider decides who is an admin. */
async function syncRole(db: Db, env: Env, user: UserRow, held: Set<string>): Promise<UserRow> {
  if (!env.OIDC_ADMIN_VALUES.length) return user;
  const shouldBeAdmin = env.OIDC_ADMIN_VALUES.some((value) => held.has(value));
  if (shouldBeAdmin === (user.role === "admin")) return user;
  // Never lock everybody out of administration.
  if (!shouldBeAdmin && (await countActiveAdmins(db)) <= 1) return user;
  const role: Role = shouldBeAdmin ? "admin" : "member";
  const [updated] = await db.update(users).set({ role }).where(eq(users.id, user.id)).returning();
  return updated!;
}

