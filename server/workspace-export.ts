import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asc } from "drizzle-orm";
import { resolveLevel } from "../shared/access.ts";
import { walk } from "../shared/editor/json.ts";
import { toMarkdown } from "../shared/editor/markdown.ts";
import { byPosition } from "../shared/order.ts";
import type { Actor, PageRow } from "./access.ts";
import type { App } from "./app.ts";
import { getWorkspace } from "./auth/accounts.ts";
import { comments, databaseProperties, databaseViews, files, pageGrants, pages, users } from "./db/index.ts";
import { MissingFileError } from "./lib/storage.ts";
import { cleanName, type ZipEntry } from "./lib/zip.ts";
import { indexBody } from "./pages.ts";
import { loadSections } from "./sections.ts";

/**
 * The version of the format in `docs/export-format.md`, which other software relies on. Additions keep the number.
 * It goes up when something that was there changes its meaning or disappears.
 */
const VERSION = 1;

/** The description of the format. It goes into every export, so that the file explains itself. */
function description(): string {
  // Next to the bundle in a build, in `docs` in the source tree.
  const found = ["./export-format.md", "../docs/export-format.md"].map((path) => fileURLToPath(new URL(path, import.meta.url))).find(existsSync);
  if (!found) throw new Error("The description of the export format is missing from this build.");
  return readFileSync(found, "utf8");
}

/** Everything this person can open, except the trash, in the format for other software. */
export async function* workspaceEntries(app: App, actor: Actor, { includePrivate }: { includePrivate: boolean }): AsyncGenerator<ZipEntry> {
  const { db, docs, storage, env } = app;
  // Whole tables, because there can be more pages than a query takes ids.
  const [workspace, sections, everyone, all, grants, properties, views, discussions, uploads] = await Promise.all([
    getWorkspace(db),
    loadSections(db),
    db.select().from(users).orderBy(asc(users.createdAt)),
    db.select().from(pages),
    db.select().from(pageGrants),
    db.select().from(databaseProperties),
    db.select().from(databaseViews),
    db.select().from(comments).orderBy(asc(comments.createdAt)),
    db.select().from(files).orderBy(asc(files.createdAt)),
  ]);
  const nodes = new Map(all.map((page) => [page.id, page]));
  const granted = new Map(grants.filter((grant) => grant.userId === actor.id).map((grant) => [grant.pageId, grant.level]));
  /** The page whose rules apply: the first one going up that does not inherit. */
  const ruling = (page: PageRow): PageRow => {
    const parent = page.access === "inherit" && page.parentId ? nodes.get(page.parentId) : undefined;
    return parent ? ruling(parent) : page;
  };
  const included = new Map(
    all
      .filter((page) => !page.trashedAt && (includePrivate || ruling(page).access !== "private"))
      .filter((page) => resolveLevel(actor, page.id, (id) => nodes.get(id), (id) => granted.get(id)))
      .map((page) => [page.id, page]),
  );
  // A page can be open to this person while the one above it is not. Then it is at the top here.
  const parentOf = (page: PageRow) => (page.parentId && included.has(page.parentId) ? page.parentId : null);
  const sectionOf = (page: PageRow) => {
    const { access, sectionId } = ruling(page);
    return parentOf(page) || access === "private" ? null : (sectionId ?? sections[0]!.id);
  };
  const byParent = Map.groupBy([...included.values()].sort(byPosition), parentOf);
  const ordered: PageRow[] = [];
  const place = (page: PageRow) => {
    ordered.push(page);
    byParent.get(page.id)?.forEach(place);
  };
  const top = Map.groupBy(byParent.get(null) ?? [], sectionOf);
  for (const id of [...sections.map((section) => section.id), null]) top.get(id)?.forEach(place);

  const grantsOf = Map.groupBy(grants, (grant) => grant.pageId);
  const propertiesOf = Map.groupBy(properties.sort(byPosition), (property) => property.databaseId);
  const viewsOf = Map.groupBy(views.sort(byPosition), (view) => view.databaseId);
  const commentsOf = Map.groupBy(discussions, (comment) => comment.pageId);
  const attached = uploads.filter((file) => (file.pageId ? included.has(file.pageId) : file.id === workspace?.iconFileId));
  const filePaths = new Map(attached.map((file) => [file.id, `files/${file.id}/${cleanName(file.name)}`]));
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

  yield { path: "FORMAT.md", content: description() };

  for (const page of ordered) {
    const parentId = parentOf(page);
    const columns = (parentId && propertiesOf.get(parentId)) || [];
    const rules = page.access !== "inherit" || !parentId ? ruling(page) : null;
    const isDatabase = page.kind === "database";
    const body = isDatabase ? null : await docs.read(page.id);
    if (body) {
      walk(body, ({ type, attrs }) => {
        // The label is from when the page was mentioned. The name of one that is not in here must not get out.
        if (type === "mention" && attrs?.kind === "page") attrs.label = included.has(String(attrs.target)) ? included.get(String(attrs.target))!.title || "Untitled" : "Private page";
      });
    }
    yield {
      path: `pages/${page.id}.json`,
      modified: page.updatedAt,
      content: json({
        id: page.id,
        kind: page.kind,
        parentId,
        sectionId: sectionOf(page),
        title: page.title,
        icon: page.icon,
        cover: page.cover,
        template: page.isTemplate,
        index: page.isIndex,
        locked: page.locked,
        fullWidth: page.fullWidth,
        smallText: page.smallText,
        createdAt: page.createdAt,
        createdBy: page.createdBy,
        updatedAt: page.updatedAt,
        updatedBy: page.updatedBy,
        archivedAt: page.archivedAt,
        access: rules && { mode: rules.access, level: rules.access === "workspace" ? rules.workspaceLevel : null, ownerId: rules.ownerId },
        sharedWith: (grantsOf.get(page.id) ?? []).map(({ userId, level }) => ({ personId: userId, level })),
        // Left over from a database it was in before, there can be more.
        properties: Object.fromEntries(columns.flatMap(({ id }) => (page.properties[id] == null ? [] : [[id, page.properties[id]]]))),
        ...(isDatabase && {
          database: {
            properties: (propertiesOf.get(page.id) ?? []).map(({ id, name, type, config }) => ({ id, name, type, config })),
            views: (viewsOf.get(page.id) ?? []).map(({ id, name, type, config }) => ({ id, name, type, config })),
          },
        }),
        comments: (commentsOf.get(page.id) ?? []).map(({ id, threadId, authorId, body, quote, createdAt, editedAt, resolvedAt, resolvedBy }) => ({ id, threadId, authorId, body, quote, createdAt, editedAt, resolvedAt, resolvedBy })),
        body,
      }),
    };
    if (body) {
      yield {
        path: `pages/${page.id}.md`,
        modified: page.updatedAt,
        content: toMarkdown(page.isIndex ? indexBody(page.id, (id) => (included.get(id)?.kind === "database" ? [] : (byParent.get(id) ?? []))) : body, {
          pageLink: (id) => {
            const target = included.get(id);
            return target ? { title: target.title || "Untitled", href: `${id}.${target.kind === "database" ? "json" : "md"}` } : null;
          },
          fileHref: (id) => `../${(filePaths.get(id) ?? `files/${id}`).split("/").map(encodeURIComponent).join("/")}`,
        }),
      };
    }
  }

  const missing = new Set<string>();
  for (const file of attached) {
    try {
      yield { path: filePaths.get(file.id)!, content: await storage.read(file.storageKey), modified: file.createdAt };
    } catch (error) {
      // One lost file should not keep everything else from getting out.
      if (!(error instanceof MissingFileError)) throw error;
      missing.add(file.id);
    }
  }

  // At the end, when it is known which files are there. Without it, the export is not complete.
  yield {
    path: "mindframe.json",
    content: json({
      format: "mindframe-export",
      version: VERSION,
      exportedAt: new Date(),
      url: env.APP_URL,
      workspace: { name: workspace?.name ?? "", icon: workspace?.icon ?? null, iconFileId: workspace?.iconFileId ?? null },
      sections: sections.map(({ id, name }) => ({ id, name })),
      people: everyone.map(({ id, name, email, role, deactivatedAt }) => ({ id, name, email, role, active: !deactivatedAt })),
      pages: ordered.map((page) => ({ id: page.id, parentId: parentOf(page), kind: page.kind, title: page.title })),
      files: attached.map(({ id, pageId, name, mime, size, createdAt, createdBy }) => ({ id, pageId, name, mime, size, path: missing.has(id) ? null : filePaths.get(id)!, createdAt, createdBy })),
    }),
  };
}
