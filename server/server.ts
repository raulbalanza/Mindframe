import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify";
import { and, eq, lt, sql } from "drizzle-orm";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { App } from "./app.ts";
import { getWorkspace } from "./auth/accounts.ts";
import { Oidc } from "./auth/oidc.ts";
import { readSession, SESSION_COOKIE } from "./auth/sessions.ts";
import { connect, invites, pages, passwordResets, sessions, type Connection } from "./db/index.ts";
import { Docs } from "./docs.ts";
import type { Env } from "./env.ts";
import { Events } from "./events.ts";
import { registerExport } from "./export.ts";
import { registerFiles } from "./files.ts";
import { createMailer } from "./lib/mail.ts";
import { RateLimiter } from "./lib/rate-limit.ts";
import { createStorage, removeFiles } from "./lib/storage.ts";
import { registerMcp } from "./mcp/index.ts";
import { Importer, registerImports } from "./imports/index.ts";
import { destroyPages } from "./pages.ts";
import { appRouter, type AppRouter } from "./routers/index.ts";
import { createContext } from "./trpc.ts";

const TRASH_DAYS = 30;

export interface Running {
  app: App;
  server: FastifyInstance;
  close: () => Promise<void>;
}

/** Remove what has expired: sessions, invitations, reset links and old trash. */
export async function cleanUp({ db, storage }: App): Promise<void> {
  const now = new Date();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.delete(invites).where(lt(invites.expiresAt, now));
  await db.delete(passwordResets).where(lt(passwordResets.expiresAt, now));
  const old = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.trashRootId, pages.id), lt(pages.trashedAt, new Date(now.getTime() - TRASH_DAYS * 86_400_000))));
  await removeFiles(storage, await destroyPages(db, old.map((page) => page.id)));
}

export async function createServer(env: Env, options: { logger?: boolean; connection?: Connection; storeDelay?: number } = {}): Promise<Running> {
  const connection = options.connection ?? (await connect(env.DATABASE_URL));
  const { db } = connection;
  const events = new Events();
  const app: App = {
    env,
    db,
    events,
    docs: new Docs(db, events, options.storeDelay),
    mailer: createMailer(env),
    storage: createStorage(env),
    oidc: new Oidc({ env, db }),
    limiter: new RateLimiter(),
    importer: new Importer(),
  };
  const server = Fastify({
    logger: options.logger ? { level: "info", redact: ["req.headers.cookie", "req.headers.authorization"] } : false,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 25 * 1024 * 1024,
    routerOptions: { maxParamLength: 5000 },
  });
  const origin = new URL(env.APP_URL).origin;
  const secure = env.APP_URL.startsWith("https:");

  await server.register(cookie);
  await server.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        mediaSrc: ["'self'", "blob:", "https:"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'", origin.replace(/^http/, "ws")],
        frameSrc: ["https:"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: secure,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: secure,
  });
  await server.register(multipart, { limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });

  // Another site must not be able to make changes with somebody's cookie.
  server.addHook("onRequest", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD") return;
    const from = request.headers.origin;
    if (from && from !== origin) {
      return reply.code(403).send({ message: `This server expects to be opened at ${env.APP_URL}. Check APP_URL.` });
    }
  });

  await server.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: appRouter,
      createContext: (context) => createContext(app, context),
      onError: ({ error, path: name }) => {
        if (error.code === "INTERNAL_SERVER_ERROR") server.log.error(error, `${name} failed`);
      },
    } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"],
  });
  app.oidc.register(server);
  registerFiles(server, app);
  registerExport(server, app);
  registerImports(server, app);
  registerMcp(server, app);
  server.get("/health", async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ status: "database unavailable" });
    }
  });

  /** Lets browsers install the workspace as an app, under its own name. */
  server.get("/manifest.webmanifest", async (_request, reply) => {
    const name = (await getWorkspace(db))?.name ?? "Mindframe";
    return reply.header("Content-Type", "application/manifest+json").header("Cache-Control", "no-cache").send(
      JSON.stringify({
        id: "/",
        name,
        short_name: name,
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#ffffff",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      }),
    );
  });

  // The built web app. In development Vite serves it instead.
  const web = ["../web", "../dist/web"].map((entry) => fileURLToPath(new URL(entry, import.meta.url))).find((entry) => existsSync(path.join(entry, "assets")));
  if (web) {
    await server.register(fastifyStatic, {
      root: web,
      wildcard: false,
      setHeaders: (response, file) => {
        response.header("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    server.setNotFoundHandler((request, reply) => {
      const wantsPage = request.method === "GET" && !/^\/(trpc|files|auth|assets|export|import|\.well-known)\//.test(request.url);
      if (!wantsPage) return reply.code(404).send({ message: "Not found" });
      if (request.url.startsWith("/s/")) reply.header("X-Robots-Tag", "noindex");
      return reply.header("Cache-Control", "no-cache").sendFile("index.html");
    });
  }

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 20 * 1024 * 1024 });
  const upgrade = async (request: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(request.url ?? "/", env.APP_URL);
    if (url.pathname !== "/live/doc" && url.pathname !== "/live/events") return reject("404 Not Found");
    // Browsers send cookies along with WebSocket requests from any site.
    if (request.headers.origin !== origin) return reject("403 Forbidden");
    const session = await readSession(db, env, server.parseCookie(request.headers.cookie ?? "")[SESSION_COOKIE]);
    if (!session) return reject("401 Unauthorized");
    sockets.handleUpgrade(request, socket, head, (ws: WebSocket) => {
      const who = { userId: session.user.id, sessionId: session.id };
      if (url.pathname === "/live/events") {
        events.add(ws, who);
        const ping = setInterval(() => ws.ping(), 30_000);
        ws.on("close", () => clearInterval(ping));
        return;
      }
      const client = app.docs.hocuspocus.handleConnection(ws, new Request(url, { headers: { origin } }), {
        user: { id: session.user.id, role: session.user.role },
        sessionId: session.id,
      });
      ws.on("message", (data: Buffer) => client.handleMessage(new Uint8Array(data)));
      ws.on("close", (code, reason) => client.handleClose({ code, reason: reason.toString() } as CloseEvent));
      ws.on("error", () => ws.terminate());
    });
  };
  server.server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    upgrade(request, socket, head).catch((error) => {
      server.log.error(error, "WebSocket upgrade failed");
      socket.destroy();
    });
  });

  const timer = setInterval(() => cleanUp(app).catch((error) => server.log.error(error, "Clean-up failed")), 6 * 60 * 60 * 1000);
  timer.unref();

  return {
    app,
    server,
    close: async () => {
      clearInterval(timer);
      events.close();
      // Saves whatever has not been written yet.
      await app.docs.hocuspocus.destroy();
      for (const socket of sockets.clients) socket.terminate();
      await server.close();
      await connection.close();
    },
  };
}
