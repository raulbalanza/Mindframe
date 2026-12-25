import { inArray } from "drizzle-orm";
import type { Level } from "../../shared/access.ts";
import { parseValue, PROPERTY_TYPES, propertyConfigSchema, VIEW_TYPES, type PropertyConfig, type PropertyType, type PropertyValue, type ViewType } from "../../shared/database.ts";
import { plainText, type JsonNode } from "../../shared/editor/json.ts";
import { keyBetween } from "../../shared/order.ts";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { users } from "../db/index.ts";
import { pageIcon } from "../imports/icons.ts";
import { breathe, checkedBody, count, Losses, names, newId, quoted, writeImport, type ImportChoices, type ImportResult, type Plan, type Progress, type UsedFile } from "../imports/write.ts";
import type { Archive, ArchivedPage } from "./archive.ts";
import { convertBody, convertComment, convertView, type Places } from "./convert.ts";

type Column = { id: string; name: string; type: PropertyType; config: PropertyConfig };

/** Add everything in the export of a workspace to this one, or nothing when something goes wrong. */
export async function importArchive(app: Pick<App, "db" | "storage" | "env">, actor: Actor, archive: Archive, { private: choice, place, sameSections }: Omit<ImportChoices, "zone">, progress: Progress): Promise<ImportResult> {
  /** In the private section, everything is for the person who imports only. */
  const onlyMine = place.access === "private";

  // People are the same when their email address is.
  const people = new Map(archive.people.map((person) => [person.id, { ...person, email: person.email.trim().toLowerCase() }]));
  const emails = [...new Set([...people.values()].map((person) => person.email).filter(Boolean))];
  const accounts = new Map(
    emails.length ? (await app.db.select({ id: users.id, email: users.email, verified: users.emailVerified }).from(users).where(inArray(users.email, emails))).map((user) => [user.email, user]) : [],
  );
  const strangers = new Set<string>();
  const unproven = new Set<string>();
  const person = (id: string | null): string | undefined => {
    const known = people.get(id ?? "");
    const account = accounts.get(known?.email ?? "");
    if (known && !account) strangers.add(known.name || known.email);
    return account?.id;
  };
  /** The same, to give them access. Anybody could have signed up with an address that nobody checked. */
  const trusted = (id: string | null): string | undefined => {
    const found = person(id);
    if (!found || found === actor.id || accounts.get(people.get(id!)!.email)!.verified) return found;
    unproven.add(people.get(id!)!.name);
    return undefined;
  };

  // Whether a page is private is decided by the first one going up that has rules of its own. Without any, it is.
  const modes = new Map<string, "workspace" | "private">();
  const skipped: string[] = [];
  const kept: ArchivedPage[] = [];
  // New ids for everything, so that an export can be imported next to the original or more than once.
  const targets = new Map<string, { id: string; title: string }>();
  for (const page of archive.pages) {
    const mode = page.access?.mode ?? modes.get(page.parentId ?? "") ?? "private";
    modes.set(page.id, mode);
    if (choice === "skip" && mode === "private") {
      skipped.push(page.title || "Untitled");
      continue;
    }
    kept.push(page);
    targets.set(page.id, { id: newId(), title: page.title.trim().slice(0, 1000) });
  }

  const lost = new Losses<"file" | "value" | "column">();
  const attachments = new Map(archive.files.map((file) => [file.id, file]));
  const used = new Map<string, UsedFile>();
  const placesFor = (title: string): Places => ({
    page: (id) => targets.get(id),
    person,
    file: (id) => {
      const file = attachments.get(id);
      // A file is only as open as the page it belongs to, so that one is where it goes.
      const pageId = targets.get(file?.pageId ?? "")?.id;
      const size = file?.path ? archive.sizeOf(file.path) : null;
      if (!file?.path || size === null || !pageId) {
        // It is no loss when it belongs to a page that was left out.
        if (!file || pageId) lost.add("file", file?.name || "a file whose name is unknown", title);
        return undefined;
      }
      if (!used.has(id)) used.set(id, { id: newId(), pageId, source: file.path, name: (file.name || "file").slice(0, 300), mime: file.mime.slice(0, 200) || "application/octet-stream", size });
      return used.get(id)!.id;
    },
    link: (href) => {
      const base = archive.url.replace(/\/+$/, "");
      const local = base && href.startsWith(`${base}/`) ? href.slice(base.length) : href;
      const [, id, rest] = /^\/p\/([^/?#]+)(.*)$/.exec(local) ?? [];
      const page = targets.get(id ?? "");
      return page && `${app.env.APP_URL}/p/${page.id}${rest}`;
    },
  });

  const databases = new Map<string, Map<string, Column>>();
  for (const { id, title, database } of kept) {
    if (!database) continue;
    const columns = new Map<string, Column>();
    for (const { id: old, name, type, config } of database.properties) {
      if (!(PROPERTY_TYPES as readonly string[]).includes(type)) {
        lost.add("column", name, title);
        continue;
      }
      const { databaseId, ...given } = (typeof config === "object" && config !== null ? config : {}) as Record<string, unknown>;
      const parsed = propertyConfigSchema.safeParse(given);
      const target = typeof databaseId === "string" ? targets.get(databaseId)?.id : undefined;
      columns.set(old, { id: newId(), name: name.slice(0, 200), type: type as PropertyType, config: { ...(parsed.success && parsed.data), ...(target && { databaseId: target }) } });
    }
    databases.set(id, columns);
  }

  const valuesOf = (page: ArchivedPage, places: Places): Record<string, PropertyValue> => {
    const values: Record<string, PropertyValue> = {};
    for (const [old, column] of databases.get(page.parentId ?? "") ?? []) {
      let value = page.properties[old];
      if (value == null) continue;
      if (Array.isArray(value) && column.type === "person") value = value.flatMap((id) => person(String(id)) ?? []);
      if (Array.isArray(value) && column.type === "relation") value = value.flatMap((id) => places.page(String(id))?.id ?? []);
      try {
        const parsed = parseValue(column, value);
        if (parsed !== null) values[column.id] = parsed;
      } catch {
        lost.add("value", column.name, page.title);
      }
    }
    return values;
  };

  const accessOf = (page: ArchivedPage, isTop: boolean): Pick<Plan, "access" | "workspaceLevel" | "ownerId" | "grants"> => {
    if (onlyMine) return { access: isTop ? "private" : "inherit", workspaceLevel: "full" };
    // Several entries for a person would not be saved.
    const grants = new Map<string, Level>();
    for (const { personId, level } of page.sharedWith) {
      const userId = trusted(personId);
      if (userId) grants.set(userId, level);
    }
    const shared = { grants: [...grants].map(([userId, level]) => ({ userId, level })) };
    if (!page.access && !isTop) return { access: "inherit", workspaceLevel: "full", ...shared };
    const mode = page.access?.mode ?? "private";
    const opened = mode === "private" && choice === "workspace";
    return {
      access: mode === "workspace" || (opened && isTop) ? "workspace" : opened ? "inherit" : "private",
      workspaceLevel: page.access?.level ?? "edit",
      ownerId: trusted(page.access?.ownerId ?? null) ?? actor.id,
      ...shared,
    };
  };

  const sections = new Map(archive.sections.map((section) => [section.id, section.name]));
  const damaged: string[] = [];
  const now = new Date();
  const plans = new Map<string, Plan>();
  const last = new Map<string, string>();
  for (const page of kept) {
    const { id, title } = targets.get(page.id)!;
    const places = placesFor(title);
    // The page above can have been left out.
    const parent = plans.get(page.parentId ?? "");
    const position = keyBetween(last.get(parent?.id ?? ""), null);
    last.set(parent?.id ?? "", position);

    let body: JsonNode | null = null;
    if (page.kind === "page") {
      const source = page.body ? convertBody(page.body, places) : null;
      const checked = checkedBody(
        () => {
          if (!source) throw new Error("There is no text in the export");
          return source;
        },
        () => (source ? plainText(source).split("\n") : []),
      );
      body = checked.body;
      if (checked.damaged) damaged.push(title || "Untitled");
    }

    const columns = databases.get(page.id) ?? (page.kind === "database" ? new Map<string, Column>() : undefined);
    const access = accessOf(page, !parent);
    const isOpenTop = !parent && access.access === "workspace";
    // Pages archived in one go have the same time. They are restored together.
    const archivedAt = page.archivedAt ?? parent?.archivedAt ?? null;
    const archivedAlong = parent?.archivedAt && archivedAt?.getTime() === parent.archivedAt.getTime();
    // Replies need the comment they belong to.
    const comments = page.comments.filter((comment) => comment.body.trim());
    const threads = new Map(comments.filter((comment) => !comment.threadId).map((comment) => [comment.id, newId()]));
    plans.set(page.id, {
      id,
      parentId: parent?.id ?? null,
      title,
      icon: pageIcon(page.icon),
      cover: page.cover.startsWith("file:") ? ((file) => (file ? `file:${file}` : null))(places.file(page.cover.slice(5))) : /^wash:[a-z]+$/.test(page.cover) ? page.cover : null,
      body,
      ...access,
      sectionId: isOpenTop ? place.sectionId : null,
      sectionName: isOpenTop && sameSections ? sections.get(page.sectionId ?? "") : undefined,
      isTemplate: page.template,
      isIndex: page.index,
      locked: page.locked,
      fullWidth: page.fullWidth,
      smallText: page.smallText,
      createdBy: person(page.createdBy) ?? null,
      updatedBy: person(page.updatedBy) ?? null,
      createdAt: page.createdAt ?? now,
      updatedAt: page.updatedAt ?? now,
      archivedAt,
      archiveRootId: archivedAt && (archivedAlong ? parent!.archiveRootId : id),
      position,
      properties: valuesOf(page, places),
      ...(columns && {
        columns: [...columns.values()],
        views: (page.database?.views ?? [])
          .filter((view) => (VIEW_TYPES as readonly string[]).includes(view.type))
          .map((view) => ({ name: view.name.slice(0, 200), type: view.type as ViewType, config: convertView(view.config, columns, places) })),
      }),
      comments: comments.map((comment) => {
        const thread = threads.get(comment.threadId ?? "") ?? null;
        return {
          id: threads.get(comment.id) ?? newId(),
          threadId: thread,
          authorId: person(comment.authorId) ?? null,
          body: convertComment(comment.body, places).slice(0, 10_000),
          quote: thread ? null : comment.quote.slice(0, 1000) || null,
          createdAt: comment.createdAt ?? now,
          editedAt: comment.editedAt,
          resolvedAt: comment.resolvedAt,
          resolvedBy: person(comment.resolvedBy) ?? null,
        };
      }),
    });
    progress("pages", plans.size, kept.length);
    await breathe();
  }

  const all = [...plans.values()];
  const files = [...used.values()];
  await writeImport(app, actor, all, files, archive.openFile, progress);

  const result: ImportResult = { top: [], pages: all.length, files: files.length, notes: [] };
  const elsewhere: string[] = [];
  const inside = new Map<string, number>();
  // From the last to the first, so that everything below a page was counted before it.
  for (const plan of all.toReversed()) if (plan.parentId) inside.set(plan.parentId, (inside.get(plan.parentId) ?? 0) + (inside.get(plan.id) ?? 0) + 1);
  for (const { id, parentId, title, icon, columns, access, ownerId, grants } of all) {
    if (parentId) continue;
    if (access === "private" && (ownerId ?? actor.id) !== actor.id && !grants?.some((grant) => grant.userId === actor.id)) elsewhere.push(title || "Untitled");
    else result.top.push({ id, title, icon, kind: columns ? "database" : "page", pages: inside.get(id) ?? 0, private: access === "private" });
  }

  const { notes } = result;
  if (skipped.length) notes.push(`${count(skipped.length, "private page was", "private pages were")} left out, as you chose: ${quoted(skipped)}.`);
  if (elsewhere.length) notes.push(`${count(elsewhere.length, "private page", "private pages")} went back to the people they belong to, and you cannot open ${elsewhere.length === 1 ? "it" : "them"}: ${quoted(elsewhere)}.`);
  if (strangers.size) notes.push(`These people have no account here: ${names(strangers)}. Their pages and comments show no author, nothing is shared with them, and mentions of them became plain text.`);
  if (unproven.size) notes.push(`The email addresses of these people were never confirmed, so nothing was shared with them: ${names(unproven)}. Share pages with them yourself.`);
  if (lost.size("file")) notes.push(`${count(lost.size("file"), "file is", "files are")} missing from the export: ${lost.names("file")}. Used in ${lost.where("file")}.`);
  if (lost.size("column")) notes.push(`Properties of a kind this version of Mindframe does not know were left out: ${lost.names("column")}. They were in ${lost.where("column")}.`);
  if (lost.size("value")) notes.push(`Some values do not fit their property and were left out (${lost.names("value")}). Look in ${lost.where("value")}.`);
  if (damaged.length) notes.push(`Only the plain text of these pages could be read: ${quoted(damaged)}.`);
  return result;
}
