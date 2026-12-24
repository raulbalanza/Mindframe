import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTRPCClient, httpLink } from "@trpc/client";
import { loadEnv } from "../server/env.ts";
import type { AppRouter } from "../server/routers/index.ts";
import { createServer } from "../server/server.ts";

export const ORIGIN = "http://mindframe.test";

/** A complete server on a throwaway database. */
export async function startServer(overrides: Record<string, string> = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mindframe-test-"));
  const env = loadEnv({ DATABASE_URL: "memory:", APP_URL: ORIGIN, DATA_DIR: dataDir, ...overrides });
  const running = await createServer(env, { storeDelay: 20 });

  /** A browser with its own cookies. */
  const browser = () => {
    const jar = new Map<string, string>();
    const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const request = async (method: string, url: string, options: { headers?: Record<string, string>; body?: string | Buffer } = {}) => {
      const response = await running.server.inject({
        method: method as "GET",
        url: url.replace(ORIGIN, ""),
        headers: { origin: ORIGIN, cookie: cookie(), ...options.headers },
        payload: options.body,
      });
      for (const { name, value, maxAge } of response.cookies as { name: string; value: string; maxAge?: number }[]) {
        if (!value || maxAge === 0) jar.delete(name);
        else jar.set(name, value);
      }
      return response;
    };
    const api = createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: `${ORIGIN}/trpc`,
          fetch: async (url, init) => {
            const response = await request(init?.method ?? "GET", String(url), {
              headers: init?.headers as Record<string, string>,
              body: init?.body as string | undefined,
            });
            return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } });
          },
        }),
      ],
    });
    return { api, request, jar, cookie };
  };

  const admin = browser();
  const setup = () =>
    admin.api.auth.setup.mutate({ workspaceName: "Test", name: "Ada", email: "ada@example.com", password: "correct horse battery" });

  /** Invite somebody and accept on their behalf. */
  const join = async (name: string, role: "admin" | "member" | "guest" = "member") => {
    const { link } = await admin.api.members.invite.mutate({ email: `${name.toLowerCase()}@example.com`, role });
    const person = browser();
    await person.api.auth.acceptInvitation.mutate({ token: link.split("/").pop()!, name, password: "a long password" });
    const { user } = await person.api.auth.status.query();
    return { ...person, id: user!.id };
  };

  return {
    ...running,
    browser,
    admin,
    setup,
    join,
    stop: async () => {
      await running.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;
