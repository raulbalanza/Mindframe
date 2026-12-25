import { and, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { App } from "./app.ts";
import { rawValue, valueText } from "../shared/database.ts";
import { toMarkdown } from "../shared/editor/markdown.ts";
import { byPosition } from "../shared/order.ts";
import { descendantIds, levelsFor, requirePage, type Actor, type PageRow } from "./access.ts";
import { getWorkspace } from "./auth/accounts.ts";
import { readSession, SESSION_COOKIE } from "./auth/sessions.ts";
import { files, pages, users } from "./db/index.ts";
import { toCsv } from "./import.ts";
import { cleanName, zipStream, type ZipEntry } from "./lib/zip.ts";
import { indexBody, loadDatabase } from "./pages.ts";
import { loadRows } from "./routers/databases.ts";
import { workspaceEntries } from "./workspace-export.ts";

/** Give every page a path, with children in a folder named after their parent. */
function layout(root: PageRow, all: PageRow[]): Map<string, string> {
  const paths = new Map<string, string>();
  const byParent = Map.groupBy(all, (page) => page.parentId);
  const place = (page: PageRow, folder: string, used: Set<string>) => {
    let name = cleanName(page.title);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${cleanName(page.title)} ${n}`;
    used.add(name.toLowerCase());
    paths.set(page.id, `${folder}${name}`);
    const inner = new Set<string>();
    for (const child of (byParent.get(page.id) ?? []).sort(byPosition)) place(child, `${folder}${name}/`, inner);
  };
  place(root, "", new Set());
  return paths;
}

function relative(from: string, to: string): string {
  const base = from.split("/").slice(0, -1);
  const target = to.split("/");
  let shared = 0;
  while (shared < base.length && shared < target.length - 1 && base[shared] === target[shared]) shared++;
  return [...base.slice(shared).map(() => ".."), ...target.slice(shared)].map((part) => (part === ".." ? part : encodeURIComponent(part))).join("/");
}

/** A page and everything below it, as Markdown and CSV. */
async function* pageEntries(app: App, actor: Actor, root: PageRow): AsyncGenerator<ZipEntry> {
  const { db, docs, storage } = app;
  const below = await descendantIds(db, root.id);
  const levels = await levelsFor(db, actor, below);
  const visible = [...levels.keys()];
  const children = visible.length ? await db.select().from(pages).where(and(inArray(pages.id, visible), isNull(pages.trashedAt), root.archivedAt ? undefined : isNull(pages.archivedAt))) : [];
  const all = [root, ...children];
  const paths = layout(root, all);
  const included = all.filter((page) => paths.has(page.id));
  const byId = new Map(included.map((page) => [page.id, page]));
  const inside = (id: string) => (byId.get(id)?.kind === "database" ? [] : included.filter((page) => page.parentId === id && page.id !== root.id).sort(byPosition));
  const extension = (page: PageRow) => (page.kind === "database" ? ".csv" : ".md");
  const attachments = await db.select().from(files).where(inArray(files.pageId, [...byId.keys()]));
  const filePaths = new Map(attachments.map((file) => [file.id, `files/${file.id.slice(0, 8)}-${cleanName(file.name)}`]));
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((user) => [user.id, user.name]));

  for (const page of included) {
    const here = paths.get(page.id)! + extension(page);
    if (page.kind === "database") {
      const { properties } = await loadDatabase(db, page.id);
      const rows = await loadRows(db, page.id, (row) => byId.has(row.id));
      const lookups = { userName: (id: string) => names.get(id) ?? "", pageTitle: (id: string) => byId.get(id)?.title ?? "" };
      const plain = (property: (typeof properties)[number], row: (typeof rows)[number]) => {
        const value = rawValue(row, property);
        return property.type === "number" ? String(value ?? "") : valueText(property, value, lookups);
      };
      yield { path: here, content: toCsv([["Name", ...properties.map((p) => p.name)], ...rows.map((row) => [row.title, ...properties.map((p) => plain(p, row))])]) };
      continue;
    }
    const markdown = toMarkdown(page.isIndex ? indexBody(page.id, inside) : await docs.read(page.id), {
      pageLink: (id) => {
        const target = byId.get(id);
        if (!target) return null;
        return { title: target.title || "Untitled", href: relative(here, paths.get(id)! + extension(target)) };
      },
      fileHref: (id) => relative(here, filePaths.get(id) ?? `files/${id}`),
    });
    yield { path: here, content: `# ${page.title || "Untitled"}\n\n${markdown}` };
  }
  for (const file of attachments) yield { path: filePaths.get(file.id)!, content: await storage.read(file.storageKey) };
}

export function registerExport(server: FastifyInstance, app: App): void {
  const send = (reply: FastifyReply, name: string, entries: AsyncIterable<ZipEntry>) =>
    reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(cleanName(name))}.zip`)
      .send(zipStream(entries));

  server.get<{ Querystring: { private?: string } }>("/export/workspace", async (request, reply) => {
    const session = await readSession(app.db, app.env, request.cookies[SESSION_COOKIE]);
    if (!session) return reply.redirect("/login");
    if (session.user.role !== "admin") return reply.code(403).type("text/plain").send("Only administrators can export the workspace.");
    const name = `${(await getWorkspace(app.db))?.name ?? "Mindframe"} ${new Date().toISOString().slice(0, 10)}`;
    return send(reply, name, workspaceEntries(app, session.user, { includePrivate: request.query.private === "1" }));
  });

  server.get<{ Params: { id: string } }>("/export/:id", async (request, reply) => {
    const session = await readSession(app.db, app.env, request.cookies[SESSION_COOKIE]);
    if (!session) return reply.redirect("/login");
    if (!/^[0-9a-f-]{36}$/i.test(request.params.id)) return reply.code(404).send();
    const page = await requirePage(app.db, session.user, request.params.id, "view").catch(() => null);
    if (!page) return reply.code(404).type("text/plain").send("This page does not exist, or you do not have access to it.");
    return send(reply, page.title, pageEntries(app, session.user, page));
  });
}
