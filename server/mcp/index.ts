import { Readable } from "node:stream";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { App } from "../app.ts";
import { getWorkspace } from "../auth/accounts.ts";
import { mcpKeys, users } from "../db/index.ts";
import { hashToken } from "../lib/crypto.ts";
import type { KeyOwner } from "./reach.ts";
import { createTools } from "./tools.ts";

const MINUTE = 60_000;

/** Who made this key, if it works. Also notes that it was used, at most once a minute. */
async function ownerOf({ db }: App, header: string | undefined): Promise<KeyOwner | null> {
  const key = /^Bearer +(\S+)$/i.exec(header ?? "")?.[1];
  if (!key || !(await getWorkspace(db))?.mcpEnabled) return null;
  const [found] = await db
    .select({ keyId: mcpKeys.id, id: users.id, role: users.role, name: users.name, privateAccess: mcpKeys.privateAccess })
    .from(mcpKeys)
    .innerJoin(users, eq(users.id, mcpKeys.userId))
    .where(and(eq(mcpKeys.tokenHash, hashToken(key)), isNull(users.deactivatedAt)));
  if (!found) return null;
  const { keyId, ...owner } = found;
  const now = new Date();
  await db.update(mcpKeys).set({ lastUsedAt: now }).where(and(eq(mcpKeys.id, keyId), or(isNull(mcpKeys.lastUsedAt), lt(mcpKeys.lastUsedAt, new Date(now.getTime() - MINUTE)))));
  return owner;
}

/** Where apps such as AI assistants connect. Every request stands for itself, so there are no sessions to keep. */
export function registerMcp(server: FastifyInstance, app: App): void {
  const log = (error: unknown, name = "MCP") => server.log.error(error, `${name} failed`);
  const handler = createMcpHandler(({ authInfo }) => createTools(app, authInfo!.extra!.owner as KeyOwner, log), { onerror: (error) => server.log.warn(error, "MCP request refused") });
  server.addHook("preClose", () => handler.close());

  server.route({
    method: ["GET", "POST", "DELETE"],
    url: "/mcp",
    handler: async (request, reply) => {
      const owner = await ownerOf(app, request.headers.authorization);
      if (!owner) {
        return reply.code(401).header("WWW-Authenticate", 'Bearer realm="mindframe"').send({ message: "Send a key from your account settings as “Authorization: Bearer <key>”. This one is missing, wrong or deleted, or an administrator turned off the MCP server." });
      }
      const gone = new AbortController();
      reply.raw.on("close", () => gone.abort());
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string" && name !== "content-length") headers.set(name, value);
      const response = await handler.fetch(new Request(new URL("/mcp", app.env.APP_URL), { method: request.method, headers, signal: gone.signal }), { parsedBody: request.body, authInfo: { token: "", clientId: owner.id, scopes: [], extra: { owner } } });
      reply.code(response.status).header("Cache-Control", "no-store");
      response.headers.forEach((value, name) => void reply.header(name, value));
      return reply.send(response.body ? Readable.fromWeb(response.body as import("node:stream/web").ReadableStream) : "");
    },
  });
}
