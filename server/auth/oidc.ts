import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import * as client from "openid-client";
import type { App } from "../app.ts";
import { identities } from "../db/index.ts";
import { readClaim, resolveOidcUser, SignInError } from "./accounts.ts";
import { readSession, SESSION_COOKIE, startSession } from "./sessions.ts";

const FLOW_COOKIE = "mindframe_oidc";

interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  /** Set when a signed-in person connects their account instead of signing in. */
  linkFor?: string;
}

/** Only ever send people to a path inside the app. */
export function safeReturnTo(value: unknown): string {
  return typeof value === "string" && /^\/(?![/\\])[^\s\\]*$/.test(value) ? value : "/";
}

export class Oidc {
  private configuration?: Promise<client.Configuration>;

  constructor(private app: Pick<App, "env" | "db">) {}

  get enabled(): boolean {
    return Boolean(this.app.env.OIDC_ISSUER);
  }

  /** Discovery is done on first use, and tried again if the provider was not reachable. */
  private configure(): Promise<client.Configuration> {
    const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = this.app.env;
    this.configuration ??= client
      .discovery(
        new URL(OIDC_ISSUER!),
        OIDC_CLIENT_ID!,
        OIDC_CLIENT_SECRET,
        OIDC_CLIENT_SECRET ? undefined : client.None(),
        OIDC_ISSUER!.startsWith("http:") ? { execute: [client.allowInsecureRequests] } : undefined,
      )
      .catch((error) => {
        this.configuration = undefined;
        throw error;
      });
    return this.configuration;
  }

  private get redirectUri(): string {
    return `${this.app.env.APP_URL}/auth/oidc/callback`;
  }

  /** Where to send the browser to sign out at the provider as well. */
  async signOutUrl(idToken: string | null): Promise<string | null> {
    if (!this.enabled || !idToken) return null;
    try {
      const config = await this.configure();
      if (!config.serverMetadata().end_session_endpoint) return null;
      return client.buildEndSessionUrl(config, {
        id_token_hint: idToken,
        post_logout_redirect_uri: `${this.app.env.APP_URL}/login`,
      }).href;
    } catch {
      return null;
    }
  }

  register(server: FastifyInstance): void {
    const { env, db } = this.app;
    const fail = (reply: FastifyReply, message: string, linking = false) =>
      reply.redirect(`${linking ? "/settings/account" : "/login"}?error=${encodeURIComponent(message)}`);

    server.get("/auth/oidc", async (request: FastifyRequest<{ Querystring: { returnTo?: string; connect?: string } }>, reply) => {
      if (!this.enabled) return reply.redirect("/login");
      const flow: Flow = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
        returnTo: safeReturnTo(request.query.returnTo),
      };
      if (request.query.connect) {
        const session = await readSession(db, env, request.cookies[SESSION_COOKIE]);
        if (!session) return reply.redirect("/login");
        flow.linkFor = session.user.id;
        flow.returnTo = "/settings/account";
      }
      try {
        const url = client.buildAuthorizationUrl(await this.configure(), {
          redirect_uri: this.redirectUri,
          scope: env.OIDC_SCOPES,
          state: flow.state,
          nonce: flow.nonce,
          code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
          code_challenge_method: "S256",
        });
        reply.setCookie(FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString("base64url"), {
          path: "/auth/oidc",
          httpOnly: true,
          sameSite: "lax",
          secure: env.APP_URL.startsWith("https:"),
          maxAge: 600,
        });
        return reply.redirect(url.href);
      } catch (error) {
        request.log.error(error, "OIDC discovery failed");
        return fail(reply, `Could not reach ${env.OIDC_NAME}. Try again in a moment.`, Boolean(flow.linkFor));
      }
    });

    server.get("/auth/oidc/callback", async (request, reply) => {
      const raw = request.cookies[FLOW_COOKIE];
      reply.clearCookie(FLOW_COOKIE, { path: "/auth/oidc" });
      if (!this.enabled || !raw) return fail(reply, "That sign-in took too long. Try again.");
      let flow: Flow;
      try {
        flow = JSON.parse(Buffer.from(raw, "base64url").toString()) as Flow;
      } catch {
        return fail(reply, "That sign-in could not be completed. Try again.");
      }
      const linking = Boolean(flow.linkFor);
      try {
        const config = await this.configure();
        const callback = new URL(request.url, `${env.APP_URL}/`);
        const tokens = await client.authorizationCodeGrant(config, callback, {
          pkceCodeVerifier: flow.verifier,
          expectedState: flow.state,
          expectedNonce: flow.nonce,
          idTokenExpected: true,
        });
        const idClaims = tokens.claims()!;
        const profile = config.serverMetadata().userinfo_endpoint
          ? await client.fetchUserInfo(config, tokens.access_token, idClaims.sub)
          : {};
        const claims: Record<string, unknown> = { ...idClaims, ...profile };
        const text = (key: string) => (typeof claims[key] === "string" ? (claims[key] as string) : undefined);
        const identity = { issuer: idClaims.iss, subject: idClaims.sub };

        if (flow.linkFor) {
          const session = await readSession(db, env, request.cookies[SESSION_COOKIE]);
          if (session?.user.id !== flow.linkFor) throw new SignInError("You were signed out in the meantime. Sign in and try again.");
          const [taken] = await db
            .select()
            .from(identities)
            .where(and(eq(identities.issuer, identity.issuer), eq(identities.subject, identity.subject)));
          if (taken && taken.userId !== session.user.id) {
            throw new SignInError(`That ${env.OIDC_NAME} account already belongs to somebody else in this workspace.`);
          }
          await db.insert(identities).values({ ...identity, userId: session.user.id }).onConflictDoNothing();
          return reply.redirect(flow.returnTo);
        }

        const user = await resolveOidcUser(db, env, {
          ...identity,
          email: text("email"),
          emailVerified: claims.email_verified === true || claims.email_verified === "true",
          name: text("name") ?? text("preferred_username"),
          roles: readClaim(claims, env.OIDC_ROLE_CLAIM),
        });
        await startSession(db, env, reply, user.id, {
          method: "oidc",
          idToken: tokens.id_token,
          userAgent: request.headers["user-agent"],
          ip: request.ip,
        });
        return reply.redirect(safeReturnTo(flow.returnTo));
      } catch (error) {
        if (error instanceof SignInError) return fail(reply, error.message, linking);
        request.log.error(error, "OIDC sign-in failed");
        const denied = error instanceof client.AuthorizationResponseError && error.error === "access_denied";
        return fail(reply, denied ? "The sign-in was cancelled." : `Signing in with ${env.OIDC_NAME} did not work. Try again.`, linking);
      }
    });
  }
}
