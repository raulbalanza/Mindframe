import path from "node:path";
import { isNull } from "drizzle-orm";
import type { PropertyValue } from "../../shared/database.ts";
import type { JsonNode } from "../../shared/editor/json.ts";
import { isShownImage } from "../../shared/files.ts";
import { keyBetween } from "../../shared/order.ts";
import type { Actor } from "../access.ts";
import type { App } from "../app.ts";
import { users } from "../db/index.ts";
import { breathe, checkedBody, count, Losses, names, newId, quoted, writeImport, type ImportChoices, type ImportResult, type Plan, type Progress, type UsedFile } from "../imports/write.ts";
import type { Cell, Export, ExportedPage, Table } from "./archive.ts";
import { isCalculated, makeColumn, type Column } from "./columns.ts";
import { convertBody, type Lost } from "./convert.ts";
import { daysComeFirst, readDate, type DateContext } from "./dates.ts";
import { idIn, textOf, type Ref } from "./html.ts";

/**
 * Notion puts everything that is not in a teamspace into a folder called “Private & Shared”. Its name follows
 * the language of the person, so this rather takes too many folders for private than too few.
 */
const isSecret = (folder: string) => /^(priv|pryw|soukr|프라이빗|개인|プライベート|个人|私人|個人)/i.test(folder);

/** The export does not say what its files are. */
const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac",
  pdf: "application/pdf", zip: "application/zip", json: "application/json", txt: "text/plain", md: "text/markdown", csv: "text/csv", html: "text/html",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const typeOf = (name: string) => TYPES[path.posix.extname(name).slice(1).toLowerCase()] ?? "application/octet-stream";

/** Something that becomes a page: a page, a database, a row without a page of its own, or a folder that holds pages. */
interface Item {
  id: string;
  title: string;
  parent: Item | null;
  children: Item[];
  page?: ExportedPage;
  database?: Database;
  /** What a table says about this row, by the name of the column. */
  cells?: Map<string, Cell>;
  /** Only a folder, such as a teamspace. */
  isFolder?: boolean;
  isSecret: boolean;
}
interface Database {
  folder: string | null;
  tables: Table[];
  columns: Column[];
  values: Map<Item, Record<string, PropertyValue>>;
}

const withoutId = (name: string) => (idIn(name) ? name.replace(/[\s_-]*[0-9a-f-]{32,36}$/i, "") : name).trim();
const isWithin = (folder: string, other: string) => folder === other || folder.startsWith(`${other}/`);

/** The folder that most rows of a table have their pages in. */
function folderOf(table: Table): string | null {
  const counts = new Map<string, number>();
  for (const { ref } of table.rows) {
    if (ref.path && /\.html$/i.test(ref.path)) counts.set(path.posix.dirname(ref.path), (counts.get(path.posix.dirname(ref.path)) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Work out what is inside what, from folders and tables. */
function arrange(exported: ExportedPage[], overview: Ref[]) {
  const items: Item[] = [];
  const byPath = new Map<string, Item>();
  const byNotionId = new Map<string, Item>();
  /** The pages that have a folder for what is inside them. */
  const byFolder = new Map<string, Item>();
  const add = (title: string, more: Partial<Item> = {}): Item => {
    const item: Item = { id: newId(), title: title.slice(0, 1000), parent: null, children: [], isSecret: false, ...more };
    items.push(item);
    return item;
  };
  for (const page of exported) {
    const item = add(page.title, { page });
    byPath.set(page.path, item);
    if (page.notionId && !byNotionId.has(page.notionId)) byNotionId.set(page.notionId, item);
  }
  for (const exact of [true, false]) {
    for (const { page } of [...items] as (Item & { page: ExportedPage })[]) {
      const folder = path.posix.join(page.folder, exact ? page.stem : withoutId(page.stem));
      if (!byFolder.has(folder)) byFolder.set(folder, byPath.get(page.path)!);
    }
  }
  const find = (ref: Ref) => (ref.path ? byPath.get(ref.path) : undefined) ?? (ref.notionId ? byNotionId.get(ref.notionId) : undefined);

  // Databases that are pages first, then those in the middle of a page. Another table for the same rows is only another view.
  const databases = new Map<string, Item>();
  const tables = new Map<Table, Item>();
  const start = (item: Item, folder: string | null, table: Table) => {
    item.database = { folder, tables: [table], columns: [], values: new Map() };
    tables.set(table, item);
    if (folder) databases.set(folder, item);
  };
  for (const item of [...items]) {
    const table = item.page!.isDatabase && item.page!.tables[0];
    if (!table) continue;
    const folder = folderOf(table);
    if (!folder || byFolder.get(folder) === item) start(item, folder ?? path.posix.join(item.page!.folder, item.page!.stem), table);
  }
  const waiting = items.flatMap((item) => item.page!.tables.filter((table) => !tables.has(table)).map((table) => ({ item, table, folder: folderOf(table) })));
  const isHome = ({ item, folder }: (typeof waiting)[number]) => folder !== null && byFolder.get(path.posix.dirname(folder)) === item;
  for (const { item, table, folder } of waiting.sort((a, b) => Number(isHome(b)) - Number(isHome(a)))) {
    const known = folder ? databases.get(folder) : undefined;
    if (known) {
      known.database!.tables.push(table);
      tables.set(table, known);
      continue;
    }
    const home = folder ? byFolder.get(path.posix.dirname(folder)) : undefined;
    // A row can show the database it is in. That one is not inside the row.
    const parent = home ?? (folder && isWithin(item.page!.folder, folder) ? null : item);
    const database = add(table.title || withoutId(path.posix.basename(folder ?? "")), { parent });
    start(database, folder, table);
  }

  const folders = new Map<string, Item>();
  const holder = (folder: string): Item | null => {
    if (folder === "." || folder === "") return null;
    const known = databases.get(folder) ?? byFolder.get(folder) ?? folders.get(folder);
    if (known) return known;
    const name = path.posix.basename(folder);
    const item = add(withoutId(name), { isFolder: true, isSecret: !folder.includes("/") && isSecret(name) });
    folders.set(folder, item);
    item.parent = holder(path.posix.dirname(folder));
    return item;
  };

  // The rows of each database, in the order of its table.
  const order = new Map<Item, number>();
  for (const database of new Set(tables.values())) {
    for (const [index, table] of database.database!.tables.entries()) {
      for (const { ref, title, cells } of table.rows) {
        let row = find(ref);
        // Its page is not in the export. Without a link there is no telling whether another view shows the same row.
        if (!row && (index === 0 || ref.path) && (title || cells.some((cell) => cell.text))) {
          row = add(title, { parent: database });
          if (ref.path) byPath.set(ref.path, row);
          if (ref.notionId) byNotionId.set(ref.notionId, row);
        }
        if (!row || (row.page && row.page.folder !== database.database!.folder)) continue;
        row.parent = database;
        row.cells ??= new Map();
        for (const [position, column] of table.columns.entries()) {
          if (position !== table.titleColumn && cells[position] && !row.cells.has(column.name)) row.cells.set(column.name, cells[position]);
        }
        if (!order.has(row)) order.set(row, order.size);
      }
    }
  }
  for (const item of [...items]) {
    if (!item.page || item.parent) continue;
    const page = byFolder.get(item.page.folder);
    // Next to the rows there may also be ordinary pages, when the database is only a part of its page.
    item.parent = page && page !== databases.get(item.page.folder) && !item.page.properties ? page : holder(item.page.folder);
    if (item.parent === item) item.parent = null;
  }
  for (const item of items) {
    if (item.database && !item.parent && !item.page && item.database.folder) item.parent = holder(path.posix.dirname(item.database.folder));
  }
  // Nothing may end up inside itself, whatever the export says.
  for (const item of items) {
    const seen = new Set<Item>([item]);
    for (let above = item; above.parent; above = above.parent) {
      if (seen.has(above.parent)) {
        above.parent = null;
        break;
      }
      seen.add(above.parent);
    }
  }

  for (const item of items) item.parent?.children.push(item);
  // Files are in no order. The best guess is the one in which the page above mentions them.
  const byName = new Intl.Collator("en", { numeric: true });
  const sort = (list: Item[], refs: Ref[]) => {
    const mentioned = new Map<Item, number>();
    for (const ref of refs) {
      const item = find(ref);
      if (item && !mentioned.has(item)) mentioned.set(item, mentioned.size);
    }
    const rank = (item: Item) => order.get(item) ?? mentioned.get(item) ?? Infinity;
    return list.sort((a, b) => (rank(a) === rank(b) ? byName.compare(a.title, b.title) : rank(a) - rank(b)));
  };
  for (const item of items) sort(item.children, [...(item.page?.links ?? []), ...overview]);
  let top = sort(items.filter((item) => !item.parent), overview);
  const [only] = top;
  // A single folder at the top would only be one more level to open.
  if (top.length === 1 && only?.isFolder) {
    for (const child of only.children) Object.assign(child, { parent: null, isSecret: only.isSecret });
    top = only.children;
  }
  return { top, find, tables };
}

/** Add an HTML export of Notion to the workspace. Either all of it is added, or nothing. */
export async function importNotion(app: App, actor: Actor, exported: Export, { private: choice, place, zone }: ImportChoices, progress: Progress): Promise<ImportResult> {
  const roots = new Set(exported.pages.filter((page) => page.folder === ".").flatMap((page) => [page.stem, withoutId(page.stem)]));
  const isLeftOut = (page: ExportedPage) => {
    const [folder] = page.folder.split("/");
    return choice === "skip" && page.folder !== "." && !roots.has(folder!) && isSecret(folder!);
  };
  const leftOut = exported.pages.filter(isLeftOut).length;
  const { top, find, tables } = arrange(exported.pages.filter((page) => !isLeftOut(page)), exported.overview);
  const paths = new Set(exported.pages.map((page) => page.path));

  // Names are all that the export says about people. Two of the same name could be mixed up.
  const accounts = new Map<string, string | undefined>();
  for (const { id, name } of await app.db.select({ id: users.id, name: users.name }).from(users).where(isNull(users.deactivatedAt))) {
    const key = name.trim().toLowerCase();
    accounts.set(key, accounts.has(key) ? undefined : id);
  }
  const person = (name: string) => accounts.get(name.replace(/^@/, "").trim().toLowerCase());

  const times = exported.pages.flatMap((page) => page.times);
  const dayFirst = daysComeFirst(times);
  const dates: DateContext = { zone, dayFirst: dayFirst ?? false, exported: exported.pages[0]!.modified };
  const guessed = dayFirst === null && times.some((text) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(text));

  const lost = new Losses<Lost>();
  const used: UsedFile[] = [];
  const damaged: string[] = [];
  const calculated = new Set<string>();
  const asText = new Set<string>();
  const strangers = new Set<string>();
  const now = new Date();
  const plans: Plan[] = [];
  const result: ImportResult = { top: [], pages: 0, files: 0, notes: [] };
  const everything: Item[] = [];
  const collect = (item: Item) => {
    everything.push(item);
    item.children.forEach(collect);
  };
  top.forEach(collect);

  /** What Notion keeps about every page, when the database shows it. */
  const about = new Map<Item, { createdAt?: Date; updatedAt?: Date; createdBy?: string; updatedBy?: string }>();
  const attached = new Map<Item, { name: string; cell: Cell }[]>();
  const rowOf = (ref: Ref) => {
    const row = find(ref);
    return row && { id: row.id, databaseId: row.parent?.database ? row.parent.id : null };
  };
  const fill = (item: Item) => {
    const { database, children: rows, title } = item;
    if (!database) return;
    const types = new Map<string, string>();
    for (const table of database.tables) table.columns.forEach((column, index) => index !== table.titleColumn && !types.get(column.name) && types.set(column.name, column.type));
    for (const row of rows) for (const { name, type } of row.page?.properties ?? []) if (type || !types.has(name)) types.set(name, type || "text");
    for (const [name, type] of types) {
      // Buttons do something in Notion, and hold nothing.
      if (type === "button") continue;
      // The page of a row has the whole value.
      const cells = rows.map((row) => row.page?.properties?.find((property) => property.name === name)?.cell ?? row.cells?.get(name));
      const where = `${name} in ${title || "Untitled"}`;
      if (type === "file" || type === "files") {
        cells.forEach((cell, index) => {
          if (cell?.links.length) attached.set(rows[index]!, [...(attached.get(rows[index]!) ?? []), { name, cell }]);
        });
        continue;
      }
      const filled = cells.map((cell) => (cell?.text ? cell : undefined));
      if (type === "createdtime" || type === "lasteditedtime") {
        const moments = filled.map((cell) => cell && readDate(cell.text, dates));
        if (moments.every((moment) => moment !== null)) {
          const isCreation = type === "createdtime";
          moments.forEach((moment, index) => moment && about.set(rows[index]!, { ...about.get(rows[index]!), [isCreation ? "createdAt" : "updatedAt"]: new Date(moment.start) }));
          database.columns.push({ id: newId(), name: name.slice(0, 200), type: isCreation ? "created_time" : "updated_time", config: {} });
          continue;
        }
      }
      if (type === "createdby" || type === "lasteditedby") {
        const people = filled.map((cell) => cell && (cell.people[0] ?? cell.text));
        if (people.every((entry) => !entry || person(entry))) {
          const isCreation = type === "createdby";
          people.forEach((entry, index) => entry && about.set(rows[index]!, { ...about.get(rows[index]!), [isCreation ? "createdBy" : "updatedBy"]: person(entry) }));
          database.columns.push({ id: newId(), name: name.slice(0, 200), type: isCreation ? "created_by" : "updated_by", config: {} });
          continue;
        }
      }
      if (["person", "createdby", "lasteditedby"].includes(type)) {
        for (const cell of filled) for (const entry of cell ? (cell.people.length ? cell.people : [cell.text]) : []) if (!person(entry)) strangers.add(entry);
      }
      const { column, values, asText: isText } = makeColumn(name, type, cells, { row: rowOf, person, date: (text) => readDate(text, dates) });
      database.columns.push(column);
      if (isCalculated(type)) calculated.add(where);
      else if (isText && !/id$/.test(type)) asText.add(where);
      values.forEach((value, index) => {
        if (value !== null) database.values.set(rows[index]!, { ...database.values.get(rows[index]!), [column.id]: value });
      });
    }
  };
  everything.forEach(fill);

  const fileFor = (ref: Ref, pageId: string): UsedFile | undefined => {
    // Pages that were left out are files of the export too.
    const found = ref.path && !paths.has(ref.path) ? exported.file(ref.path) : null;
    if (!found) return undefined;
    const name = path.posix.basename(found.path).slice(-300);
    return { id: newId(), pageId, source: found.path, name, mime: typeOf(name), size: found.size };
  };

  const write = async (item: Item, position: string) => {
    const { id, page, parent, database } = item;
    const title = item.title || "Untitled";
    const here = new Map<string, UsedFile>();
    const file = (ref: Ref) => {
      if (ref.path && !here.has(ref.path)) {
        const found = fileFor(ref, id);
        if (found) here.set(ref.path, found);
      }
      return here.get(ref.path ?? "");
    };
    let body: JsonNode | null = null;
    if (!database) {
      const nodes = page ? await exported.body(page) : [];
      const convert = (): JsonNode => {
        if (item.isFolder) return { type: "doc", content: [...item.children.map((child) => ({ type: child.database ? "databaseBlock" : "subpage", attrs: { pageid: child.id } })), { type: "paragraph" }] };
        const doc = convertBody(nodes, {
          folder: page?.folder ?? ".",
          page: find,
          file,
          database: (index) => tables.get(page!.tables[index]!)?.id,
          person,
          day: (text) => {
            const value = readDate(text, dates);
            return value && !value.end && value.start.length === 10 ? value.start : undefined;
          },
          lost: (what, name) => lost.add(what, name, title),
        });
        const line = (...content: JsonNode[]): JsonNode => ({ type: "paragraph", content });
        const label = (text: string): JsonNode => ({ type: "text", text, marks: [{ type: "bold" }] });
        const start: JsonNode[] = page?.description ? [line({ type: "text", text: page.description })] : [];
        // A row that was exported without its database.
        if (page?.properties && !parent?.database) {
          for (const { name, cell } of page.properties) {
            const value = cell.options.length ? cell.options.map((option) => option.name).join(", ") : cell.checked === null ? cell.text : cell.checked ? "Yes" : "No";
            if (value) start.push(line(label(`${name || "Untitled"}: `), { type: "text", text: value }));
          }
        }
        const end = (attached.get(item) ?? []).flatMap(({ name, cell }) => [
          line(label(name || "Files")),
          ...cell.links.map(({ ref, text }): JsonNode => {
            const found = file(ref);
            if (found) return isShownImage(found.mime) ? { type: "imageBlock", attrs: { fileid: found.id } } : { type: "fileBlock", attrs: { fileid: found.id, name: found.name, size: found.size, mime: found.mime } };
            const words = text || (ref.path ? path.posix.basename(ref.path) : ref.url) || "A file";
            if (!ref.url || /[?&]X-Amz-/i.test(ref.url)) lost.add("file", words, title);
            return line({ type: "text", text: words, ...(ref.url && /^https?:/i.test(ref.url) ? { marks: [{ type: "link", attrs: { href: ref.url } }] } : {}) });
          }),
        ]);
        const content = [...start, ...(doc.content ?? []), ...end];
        return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
      };
      const read = checkedBody(convert, () => textOf(nodes).split("\n"));
      body = read.body;
      if (read.damaged) {
        damaged.push(title);
        here.clear();
      }
    } else if (page?.description) lost.add("description", title, title);
    used.push(...here.values());

    let cover: string | null = null;
    if (page?.cover) {
      const picture = fileFor(page.cover, id);
      if (picture && isShownImage(picture.mime)) {
        used.push(picture);
        cover = `file:${picture.id}`;
      } else lost.add("cover", title, title);
    }
    if (page?.icon?.image) lost.add("icon", title, title);

    const access = parent ? "inherit" : place.access === "workspace" && (!item.isSecret || choice === "workspace") ? "workspace" : "private";
    const known = about.get(item);
    plans.push({
      id,
      parentId: parent?.id ?? null,
      title: item.title,
      icon: page?.icon?.emoji && page.icon.emoji.length <= 30 ? page.icon.emoji : null,
      cover,
      body,
      access,
      sectionId: access === "workspace" ? place.sectionId : null,
      workspaceLevel: "full",
      fullWidth: false,
      createdBy: known?.createdBy ?? actor.id,
      updatedBy: known?.updatedBy ?? null,
      createdAt: known?.createdAt ?? now,
      updatedAt: known?.updatedAt ?? now,
      position,
      properties: parent?.database?.values.get(item) ?? {},
      ...(database ? { columns: database.columns } : {}),
    });
    progress("pages", plans.length, everything.length);
    await breathe();
    let last: string | null = null;
    for (const child of item.children) await write(child, (last = keyBetween(last, null)));
  };
  for (const item of top) {
    const before = plans.length + 1;
    await write(item, "");
    const root = plans[before - 1]!;
    result.top.push({ id: root.id, title: root.title, icon: root.icon, kind: root.columns ? "database" : "page", pages: plans.length - before, private: root.access === "private" });
  }
  result.pages = plans.length;
  result.files = used.length;

  if (plans.length) await writeImport(app, actor, plans, used, exported.openFile, progress);

  const note = (text: string) => result.notes.push(text);
  if (leftOut) note(`${count(leftOut, "private page was", "private pages were")} left out, as you chose.`);
  if (lost.size("file")) note(`${count(lost.size("file"), "file is", "files are")} missing from the export: ${lost.names("file")}. Used in ${lost.where("file")}.`);
  if (asText.size) note(`These properties became text, because some of their values do not fit anything else here: ${names(asText)}.`);
  if (calculated.size) note(`Formulas and rollups kept their last result, but are not calculated any more: ${names(calculated)}.`);
  if (attached.size) note(`Databases have no property for files here, so they were added at the end of the pages of their rows. Look in ${quoted([...attached.keys()].map((item) => item.title || "Untitled"))}.`);
  if (strangers.size) note(`These people were not found among the names of the accounts here, so they are only text in databases: ${names(strangers)}.`);
  if (lost.size("person")) note(`Mentions of these people became plain text: ${lost.names("person")}.`);
  if (guessed) note("Dates such as 03/04/2026 were read with the month first, because nothing in the export says otherwise.");
  if (lost.size("link")) note(`${count(lost.size("link"), "link leads", "links lead")} to pages that ${leftOut ? "were left out or are not in the export" : "are not in the export"}, and became plain text. Look in ${lost.where("link")}.`);
  if (lost.size("icon")) note(`Only emoji can be the icon of a page, so other icons were left out. Look in ${lost.where("icon")}.`);
  if (lost.size("cover")) note(`The covers of these pages are not in the export: ${lost.where("cover")}.`);
  if (lost.size("emoji")) note(`Emoji uploaded to Notion had to be left out of the text. Look in ${lost.where("emoji")}.`);
  if (lost.size("description")) note(`Databases have no description here, so it was left out: ${lost.where("description")}.`);
  if (damaged.length) note(`Only the plain text of these pages could be read: ${quoted(damaged)}.`);
  return result;
}
