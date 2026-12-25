import { PassThrough } from "node:stream";
import { once } from "node:events";
import { and, inArray, isNull } from "drizzle-orm";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";
import type { FastifyInstance } from "fastify";
import type { App } from "./app.ts";
import { rawValue, valueText } from "../shared/database.ts";
import { toMarkdown } from "../shared/editor/markdown.ts";
import { byPosition } from "../shared/order.ts";
import { descendantIds, levelsFor, requirePage, type Actor, type PageRow } from "./access.ts";
import { readSession, SESSION_COOKIE } from "./auth/sessions.ts";
import { files, pages, users } from "./db/index.ts";
import { toCsv } from "./import.ts";
import { loadDatabase } from "./pages.ts";
import { loadRows } from "./routers/databases.ts";

const cleanName = (title: string) =>
  (title || "Untitled").normalize("NFC").replace(/[/\\?%*:|"<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 80) || "Untitled";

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

export async function writeExport(app: App, actor: Actor, root: PageRow, output: PassThrough): Promise<void> {
  const { db, docs, storage } = app;
  const below = await descendantIds(db, root.id);
  const levels = await levelsFor(db, actor, below);
  const visible = [...levels.keys()];
  const children = visible.length ? await db.select().from(pages).where(and(inArray(pages.id, visible), isNull(pages.trashedAt), root.archivedAt ? undefined : isNull(pages.archivedAt))) : [];
  const all = [root, ...children];
  const paths = layout(root, all);
  const included = all.filter((page) => paths.has(page.id));
  const byId = new Map(included.map((page) => [page.id, page]));
  const extension = (page: PageRow) => (page.kind === "database" ? ".csv" : ".md");
  const attachments = await db.select().from(files).where(inArray(files.pageId, [...byId.keys()]));
  const filePaths = new Map(attachments.map((file) => [file.id, `files/${file.id.slice(0, 8)}-${cleanName(file.name)}`]));
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((user) => [user.id, user.name]));

  const zip = new Zip((error, chunk, final) => {
    if (error) output.destroy(error);
    else {
      output.write(chunk);
      if (final) output.end();
    }
  });
  const flush = async () => {
    if (output.writableNeedDrain) await once(output, "drain");
  };
  const add = async (path: string, text: string) => {
    const entry = new ZipDeflate(path, { level: 6 });
    zip.add(entry);
    entry.push(strToU8(text), true);
    await flush();
  };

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
      await add(here, toCsv([["Name", ...properties.map((p) => p.name)], ...rows.map((row) => [row.title, ...properties.map((p) => plain(p, row))])]));
      continue;
    }
    const markdown = toMarkdown(await docs.read(page.id), {
      pageLink: (id) => {
        const target = byId.get(id);
        if (!target) return null;
        return { title: target.title || "Untitled", href: relative(here, paths.get(id)! + extension(target)) };
      },
      fileHref: (id) => relative(here, filePaths.get(id) ?? `files/${id}`),
    });
    await add(here, `# ${page.title || "Untitled"}\n\n${markdown}`);
  }
  for (const file of attachments) {
    const entry = new ZipPassThrough(filePaths.get(file.id)!);
    zip.add(entry);
    for await (const chunk of await storage.read(file.storageKey)) {
      entry.push(new Uint8Array(chunk as Buffer));
      await flush();
    }
    entry.push(new Uint8Array(0), true);
  }
  zip.end();
}

export function registerExport(server: FastifyInstance, app: App): void {
  server.get<{ Params: { id: string } }>("/export/:id", async (request, reply) => {
    const session = await readSession(app.db, app.env, request.cookies[SESSION_COOKIE]);
    if (!session) return reply.redirect("/login");
    if (!/^[0-9a-f-]{36}$/i.test(request.params.id)) return reply.code(404).send();
    const page = await requirePage(app.db, session.user, request.params.id, "view").catch(() => null);
    if (!page) return reply.code(404).type("text/plain").send("This page does not exist, or you do not have access to it.");
    const output = new PassThrough();
    writeExport(app, session.user, page, output).catch((error) => {
      request.log.error(error, "Export failed");
      output.destroy(error as Error);
    });
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(cleanName(page.title))}.zip`)
      .send(output);
  });
}
