import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { resolveOidcUser } from "../server/auth/accounts.ts";
import { safeReturnTo } from "../server/auth/oidc.ts";
import { identities, sessions, users } from "../server/db/index.ts";
import { loadEnv } from "../server/env.ts";
import { ORIGIN, startServer, type TestServer } from "./harness.ts";

describe("password accounts", () => {
  let s: TestServer;
  beforeAll(async () => void (s = await startServer()));
  afterAll(() => s.stop());

  test("setup works once and signs the admin in", async () => {
    expect((await s.admin.api.auth.status.query()).needsSetup).toBe(true);
    await s.setup();
    const status = await s.admin.api.auth.status.query();
    expect(status).toMatchObject({ needsSetup: false, workspace: { name: "Test" }, user: { role: "admin", email: "ada@example.com" } });
    await expect(
      s.browser().api.auth.setup.mutate({ workspaceName: "Mine", name: "Eve", email: "eve@example.com", password: "another password" }),
    ).rejects.toThrow("already been set up");
  });

  test("sign in and out", async () => {
    const browser = s.browser();
    await expect(browser.api.auth.login.mutate({ email: "ada@example.com", password: "wrong" })).rejects.toThrow("do not match");
    await expect(browser.api.auth.login.mutate({ email: "nobody@example.com", password: "wrong" })).rejects.toThrow("do not match");
    await browser.api.auth.login.mutate({ email: " ADA@example.com ", password: "correct horse battery" });
    expect((await browser.api.auth.status.query()).user?.name).toBe("Ada");
    const kept = browser.cookie();
    await browser.api.auth.logout.mutate();
    // The old cookie must be dead on the server too.
    const replay = await browser.request("GET", "/trpc/pages.tree", { headers: { cookie: kept } });
    expect(replay.statusCode).toBe(401);
  });

  test("repeated wrong passwords are slowed down", async () => {
    const browser = s.browser();
    const attempt = () => browser.api.auth.login.mutate({ email: "target@example.com", password: "guess" }).catch((e: Error) => e.message);
    const answers = [];
    for (let i = 0; i < 11; i++) answers.push(await attempt());
    expect(answers.at(-1)).toContain("Too many attempts");
  });

  test("sign-up is closed until an admin opens it", async () => {
    const input = { name: "Sam", email: "sam@example.com", password: "a long password" };
    await expect(s.browser().api.auth.signup.mutate(input)).rejects.toThrow("invitation");
    await s.admin.api.members.updateWorkspace.mutate({ openSignup: true });
    await s.browser().api.auth.signup.mutate(input);
    await s.admin.api.members.updateWorkspace.mutate({ openSignup: false });
  });

  test("an invitation works once and sets the role", async () => {
    const { link } = await s.admin.api.members.invite.mutate({ email: "gus@example.com", role: "guest" });
    const token = link.split("/").pop()!;
    const gus = s.browser();
    expect(await gus.api.auth.invitation.query({ token })).toMatchObject({ email: "gus@example.com", role: "guest", invitedBy: "Ada" });
    await gus.api.auth.acceptInvitation.mutate({ token, name: "Gus", password: "a long password" });
    expect((await gus.api.auth.status.query()).user?.role).toBe("guest");
    await expect(s.browser().api.auth.acceptInvitation.mutate({ token, name: "X", password: "a long password" })).rejects.toThrow("no longer valid");
  });

  test("a reset link replaces the password and ends other sessions", async () => {
    const rosa = await s.join("Rosa");
    const { link } = await s.admin.api.members.resetLink.mutate({ id: rosa.id });
    await s.browser().api.auth.resetPassword.mutate({ token: link.split("/").pop()!, password: "a brand new one" });
    expect((await rosa.api.auth.status.query()).user).toBeNull();
    await rosa.api.auth.login.mutate({ email: "rosa@example.com", password: "a brand new one" });
  });

  test("only admins manage people, and one admin always remains", async () => {
    const mia = await s.join("Mia");
    await expect(mia.api.members.invite.mutate({ email: "x@example.com", role: "admin" })).rejects.toThrow("administrators");
    await expect(mia.api.members.update.mutate({ id: mia.id, role: "admin" })).rejects.toThrow("administrators");
    const { user } = await s.admin.api.auth.status.query();
    await expect(s.admin.api.members.update.mutate({ id: user!.id, role: "member" })).rejects.toThrow("at least one administrator");
    await s.admin.api.members.update.mutate({ id: mia.id, deactivated: true });
    expect((await mia.api.auth.status.query()).user).toBeNull();
    await expect(mia.api.auth.login.mutate({ email: "mia@example.com", password: "a long password" })).rejects.toThrow("deactivated");
  });

  test("requests from other sites are refused", async () => {
    const response = await s.admin.request("POST", "/trpc/auth.logout", { headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
    expect(response.statusCode).toBe(403);
    expect((await s.admin.api.auth.status.query()).user).not.toBeNull();
  });
});

describe("OIDC accounts", () => {
  let s: TestServer;
  const env = (extra: Record<string, string> = {}) =>
    loadEnv({ DATABASE_URL: "memory:", APP_URL: ORIGIN, OIDC_ISSUER: "https://id.example", OIDC_CLIENT_ID: "x", OIDC_NAME: "Keycloak", ...extra });
  const claims = (subject: string, email: string, extra: object = {}) => ({ issuer: "https://id.example", subject, email, emailVerified: true, name: subject, roles: [] as string[], ...extra });
  beforeAll(async () => {
    s = await startServer();
    await s.setup();
  });
  afterAll(() => s.stop());

  test("creates an account once and recognises it by subject, not email", async () => {
    const first = await resolveOidcUser(s.app.db, env(), claims("kim", "kim@example.com"));
    const again = await resolveOidcUser(s.app.db, env(), claims("kim", "new-address@example.com"));
    expect(again.id).toBe(first.id);
    expect(first.role).toBe("member");
  });

  test("links to an existing account only when the email is verified", async () => {
    const lee = await s.join("Lee");
    await expect(resolveOidcUser(s.app.db, env(), claims("lee", "lee@example.com", { emailVerified: false }))).rejects.toThrow("has not verified");
    expect((await resolveOidcUser(s.app.db, env(), claims("lee", "Lee@Example.com"))).id).toBe(lee.id);
  });

  test("an account somebody registered in your name loses its password when you arrive", async () => {
    await s.admin.api.members.updateWorkspace.mutate({ openSignup: true });
    const squatter = s.browser();
    await squatter.api.auth.signup.mutate({ name: "Eve", email: "victim@example.com", password: "a long password" });
    const user = await resolveOidcUser(s.app.db, env(), claims("victim", "victim@example.com"));
    expect(user.passwordHash).toBeNull();
    expect(await s.app.db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    expect((await squatter.api.auth.status.query()).user).toBeNull();
  });

  test("invitations apply their role", async () => {
    await s.admin.api.members.invite.mutate({ email: "ivy@example.com", role: "guest" });
    expect((await resolveOidcUser(s.app.db, env({ OIDC_AUTO_PROVISION: "false" }), claims("ivy", "ivy@example.com"))).role).toBe("guest");
    await expect(resolveOidcUser(s.app.db, env({ OIDC_AUTO_PROVISION: "false" }), claims("zed", "zed@example.com"))).rejects.toThrow("invitation");
  });

  test("domains and roles are enforced", async () => {
    const restricted = env({ OIDC_ALLOWED_DOMAINS: "corp.example" });
    await expect(resolveOidcUser(s.app.db, restricted, claims("out", "out@example.com"))).rejects.toThrow("cannot join");
    await expect(resolveOidcUser(s.app.db, restricted, claims("fake", "fake@corp.example", { emailVerified: false }))).rejects.toThrow("cannot join");
    await resolveOidcUser(s.app.db, restricted, claims("in", "in@corp.example"));

    const roles = env({ OIDC_ROLE_CLAIM: "groups", OIDC_ADMIN_VALUES: "wiki-admins", OIDC_REQUIRED_VALUES: "wiki,wiki-admins" });
    await expect(resolveOidcUser(s.app.db, roles, claims("nora", "nora@example.com"))).rejects.toThrow("not allowed");
    expect((await resolveOidcUser(s.app.db, roles, claims("nora", "nora@example.com", { roles: ["/wiki-admins"] }))).role).toBe("admin");
    expect((await resolveOidcUser(s.app.db, roles, claims("nora", "nora@example.com", { roles: ["/wiki"] }))).role).toBe("member");
  });

  test("a deactivated person cannot come back in", async () => {
    const [kim] = await s.app.db.select({ id: users.id }).from(users).innerJoin(identities, eq(identities.userId, users.id)).where(eq(identities.subject, "kim"));
    await s.admin.api.members.update.mutate({ id: kim!.id, deactivated: true });
    await expect(resolveOidcUser(s.app.db, env(), claims("kim", "kim@example.com"))).rejects.toThrow("deactivated");
  });

  test("return addresses stay on this site", () => {
    expect(safeReturnTo("/p/1?x=2")).toBe("/p/1?x=2");
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", undefined]) expect(safeReturnTo(bad)).toBe("/");
  });
});

test("configuration mistakes are reported", () => {
  expect(() => loadEnv({})).toThrow("DATABASE_URL");
  expect(() => loadEnv({ DATABASE_URL: "x", PASSWORD_LOGIN: "false" })).toThrow("nobody could sign in");
  expect(() => loadEnv({ DATABASE_URL: "x", OIDC_ISSUER: "https://id.example" })).toThrow("both");
});
