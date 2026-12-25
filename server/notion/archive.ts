import { createWriteStream } from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ChildNode, Element } from "domhandler";
import { parseDocument } from "htmlparser2";
import { NotAZipError, openZip, type Zip } from "../imports/zip.ts";
import { breathe } from "../imports/write.ts";
import { badRequest } from "../lib/errors.ts";
import { classes, elements, find, findAll, has, idIn, refOf, textOf, type Ref } from "./html.ts";

const MAX_PAGE = 100 * 1024 * 1024;
const AGAIN = "Export again from Notion and choose HTML as the format.";

/** A value in a table or at the top of a page, read as everything it could be. */
export interface Cell {
  text: string;
  options: { name: string; color: string }[];
  people: string[];
  times: string[];
  checked: boolean | null;
  links: { ref: Ref; text: string }[];
}
export interface Table {
  title: string;
  /** The one that holds the names of the rows. */
  titleColumn: number;
  columns: { name: string; type: string }[];
  rows: { ref: Ref; title: string; cells: Cell[] }[];
}
export interface ExportedPage {
  path: string;
  /** The folder it is in, and the one for the pages inside it. */
  folder: string;
  /** The name of its file without the ending. */
  stem: string;
  notionId: string | null;
  title: string;
  icon: { emoji?: string; image?: string } | null;
  cover: Ref | null;
  description: string;
  /** Set on rows of a database. */
  properties: { name: string; type: string; cell: Cell }[] | null;
  /** Whether the page is a database and nothing else. */
  isDatabase: boolean;
  tables: Table[];
  /** Everything it links to, in order. */
  links: Ref[];
  /** All dates in it. */
  times: string[];
  modified: Date;
}
export interface Export {
  pages: ExportedPage[];
  /** What the overview of the export links to, in the order of the sidebar. */
  overview: Ref[];
  /** The body of a page, read again so that not all of them have to stay in memory. */
  body: (page: ExportedPage) => Promise<ChildNode[]>;
  /** A file in the export. */
  file: (path: string) => { path: string; size: number } | null;
  openFile: (path: string) => Promise<Readable>;
  close: () => void;
}

export const isTable = (element: Element) => classes(element).includes("collection-content");

/** “typesMultipleSelect” on an icon and “property-row-multi_select” on a row name the same type. */
const typeName = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "").replace("multipleselect", "multiselect").replace(/^(created|lastedited)at$/, "$1time");

export function readCell(folder: string, cell: Element): Cell {
  const links = findAll(cell.children, (element) => (element.name === "a" && Boolean(element.attribs.href)) || (element.name === "img" && !has(element, "icon")));
  const colorOf = (element: Element) => classes(element).flatMap((name) => /^select-value-color-(.+)$/.exec(name)?.[1] ?? [])[0] ?? "";
  const box = find(cell.children, (element) => has(element, "checkbox"));
  return {
    text: textOf(cell.children).trim(),
    options: findAll(cell.children, (element) => has(element, "selected-value") || has(element, "status-value")).map((element) => ({ name: textOf(element.children).trim(), color: colorOf(element) })).filter((option) => option.name),
    people: findAll(cell.children, (element) => has(element, "user")).map((element) => textOf(element)).filter(Boolean),
    times: findAll(cell.children, (element) => element.name === "time").map((element) => textOf(element)),
    checked: box ? has(box, "checkbox-on") : null,
    links: links.map((element) => ({ ref: refOf(folder, element.attribs.href ?? element.attribs.src ?? ""), text: textOf(element.children).trim() })),
  };
}

function readTable(folder: string, element: Element): Table {
  const table = element.name === "table" ? element : find(element.children, (child) => child.name === "table");
  const rows = table ? findAll(table.children, (child) => child.name === "tr").map((row) => elements(row.children).filter((cell) => ["td", "th"].includes(cell.name))) : [];
  const head = rows[0]?.every((cell) => cell.name === "th") ? rows.shift()! : [];
  const columns = head.map((cell) => {
    const icon = find(cell.children, (child) => child.name === "svg");
    return { name: textOf(cell.children).trim(), type: typeName(classes(icon ?? cell).flatMap((name) => /^types(\w+)$/.exec(name)?.[1] ?? [])[0] ?? "") };
  });
  const marked = rows[0]?.findIndex((cell) => has(cell, "cell-title")) ?? -1;
  const titleColumn = Math.max(0, marked >= 0 ? marked : columns.findIndex((column) => column.type === "title"));
  const heading = find(element.children, (child) => has(child, "collection-title"));
  return {
    title: heading ? textOf(heading.children).trim() : "",
    titleColumn,
    columns,
    rows: rows.map((row) => {
      const cells = row.map((cell) => readCell(folder, cell));
      const name = cells[titleColumn];
      return { ref: name?.links[0]?.ref ?? {}, title: name?.text ?? "", cells };
    }),
  };
}

const bodyOf = (nodes: ChildNode[]) => find(nodes, (element) => has(element, "page-body"))?.children;

/** A page of the export, or null when this is some other HTML file that somebody uploaded. */
function readPage(file: string, html: string, modified: Date): ExportedPage | null {
  const nodes = parseDocument(html).children;
  const body = bodyOf(nodes);
  if (!body) return null;
  const folder = path.posix.dirname(file);
  const stem = path.posix.basename(file).replace(/\.html$/i, "");
  const header = find(nodes, (element) => element.name === "header")?.children ?? [];
  const heading = find(header, (element) => has(element, "page-title"));
  const badge = find(header, (element) => has(element, "page-header-icon"));
  const image = badge && find(badge.children, (element) => element.name === "img");
  const emoji = badge && !image ? elements(badge.children).flatMap((element) => element.children).map((child) => ("data" in child ? child.data : "")).join("").trim() : "";
  const cover = find(header, (element) => has(element, "page-cover-image"))?.attribs.src;
  const description = find(header, (element) => has(element, "page-description"));
  const values = find(header, (element) => has(element, "properties"));
  const tables = findAll(body, isTable);
  return {
    path: file,
    folder,
    stem,
    notionId: idIn(stem) ?? idIn(find(nodes, (element) => element.name === "article")?.attribs.id ?? ""),
    title: (heading ? textOf(heading.children) : stem.replace(new RegExp(`\\s*${idIn(stem) ?? "$"}$`, "i"), "")).replace(/\s+/g, " ").trim().slice(0, 1000),
    icon: image ? { image: image.attribs.src ?? "" } : emoji ? { emoji } : null,
    cover: cover ? refOf(folder, cover) : null,
    description: description ? textOf(description.children).trim() : "",
    properties: values
      ? findAll(values.children, (element) => element.name === "tr").flatMap((row) => {
          const [name, value] = elements(row.children);
          const type = classes(row).flatMap((entry) => /^property-row-(.+)$/.exec(entry)?.[1] ?? [])[0] ?? "";
          return name && value ? [{ name: textOf(name.children).trim(), type: typeName(type), cell: readCell(folder, value) }] : [];
        })
      : null,
    isDatabase: tables.length === 1 && elements(body).filter((element) => element.name !== "br").every((element) => element === tables[0]) && !find(tables, (element) => has(element, "collection-title")),
    tables: tables.map((element) => readTable(folder, element)),
    links: findAll(body, (element) => element.name === "a" && Boolean(element.attribs.href)).map((element) => refOf(folder, element.attribs.href!)),
    times: findAll(nodes, (element) => element.name === "time").map((element) => textOf(element)),
    modified,
  };
}

/** Open an HTML export of Notion. Larger ones come as several zip files inside another one. */
export async function openExport(file: string, folder: string): Promise<Export> {
  const zips: Zip[] = [];
  const close = () => zips.forEach((zip) => zip.close());
  const add = async (name: string) => {
    const zip = await openZip(name).catch((error) => {
      throw badRequest(error instanceof NotAZipError ? "This is not a zip file. Choose the file that Notion gave you, without unpacking it." : "This zip file is damaged. Download the export from Notion again.");
    });
    zips.push(zip);
    return zip;
  };
  try {
    const outer = await add(file);
    const all = [...outer.entries.keys()];
    const parts = all.filter((name) => /\.zip$/i.test(name) && (/-Part-\d+\.zip$/i.test(name) || all.every((other) => /\.zip$/i.test(other))));
    for (const [index, name] of parts.entries()) {
      const target = path.join(folder, `part-${index}.zip`);
      await pipeline(await outer.open(name), createWriteStream(target));
      await add(target);
    }

    const files = new Map<string, { zip: Zip; name: string; size: number; modified: Date }>();
    for (const zip of zips) {
      for (const [name, { size, modified }] of zip.entries) {
        // Every part has a folder that is named after the export.
        if (!parts.includes(name)) files.set(name.replace(/^(?:Export(?:Block)?-[^/]*\/)+/, ""), { zip, name, size, modified });
      }
    }
    const names = [...files.keys()];
    // Packing the files again often puts them all into one folder. The overview is always at the top.
    const overview = names.filter((name) => path.posix.basename(name) === "index.html").sort((a, b) => a.length - b.length)[0];
    const root = overview?.slice(0, -"index.html".length) ?? "";
    if (root && names.every((name) => name.startsWith(root))) {
      for (const name of names) {
        files.set(name.slice(root.length), files.get(name)!);
        files.delete(name);
      }
    }

    const pages: ExportedPage[] = [];
    let links: Ref[] = [];
    for (const [name, { zip, name: original, size, modified }] of files) {
      if (!/\.html$/i.test(name)) continue;
      if (size > MAX_PAGE) throw badRequest(`“${name}” in this export is too large to read.`);
      const html = await zip.read(original).catch(() => {
        throw badRequest(`“${name}” in this export cannot be read. Download the export from Notion again.`);
      });
      const page = readPage(name, html.toString("utf8"), modified);
      if (page) pages.push(page);
      else if (name === "index.html") links = findAll(parseDocument(html.toString("utf8")).children, (element) => element.name === "a" && Boolean(element.attribs.href)).map((element) => refOf(".", element.attribs.href!));
      await breathe();
    }
    if (!pages.length) {
      const all = [...files.keys()];
      // Other zip files have such files in them too, but without the id that Notion adds to the names of pages.
      const isOf = (ending: RegExp) => all.length > 0 && (all.every((name) => ending.test(name)) || all.some((name) => ending.test(name) && idIn(name.replace(ending, "").replace(/_all$/, ""))));
      throw badRequest(
        isOf(/\.(md|csv)$/i)
          ? `This export has Markdown and CSV files, which leave out much of what is in the pages. ${AGAIN}`
          : isOf(/\.pdf$/i)
            ? `This export has PDF files. ${AGAIN}`
            : `There are no pages from Notion in this file. ${AGAIN}`,
      );
    }
    return {
      pages,
      overview: links,
      body: async (page) => {
        const { zip, name } = files.get(page.path)!;
        return bodyOf(parseDocument((await zip.read(name)).toString("utf8")).children) ?? [];
      },
      file: (name) => {
        const found = files.get(name);
        return found ? { path: name, size: found.size } : null;
      },
      openFile: (name) => {
        const { zip, name: original } = files.get(name)!;
        return zip.open(original);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
