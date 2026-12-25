import { randomUUID } from "node:crypto";
import type { AccessMode } from "../shared/access.ts";
import type { PropertyType, PropertyValue } from "../shared/database.ts";
import { keyBetween } from "../shared/order.ts";
import type { Actor } from "./access.ts";
import { pages, type Db } from "./db/index.ts";
import { badRequest } from "./lib/errors.ts";
import { createPage, defineDatabase } from "./pages.ts";

export function parseCsv(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const table: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') field += text[++index];
      else quoted = false;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      table.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field || row.length) table.push([...row, field]);
  return table.filter((cells) => cells.some((cell) => cell.trim()));
}

export const toCsv = (table: string[][]) =>
  table.map((row) => row.map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",")).join("\r\n") + "\r\n";

function guessType(values: string[]): PropertyType {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  if (!filled.length) return "text";
  if (filled.every((value) => /^-?\d+(\.\d+)?$/.test(value))) return "number";
  if (filled.every((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)))) return "date";
  if (filled.every((value) => /^(yes|no|true|false)$/i.test(value))) return "checkbox";
  if (filled.every((value) => /^https?:\/\/\S+$/.test(value))) return "url";
  return "text";
}

/** Make a database out of a CSV file. The first column becomes the title. */
export async function csvToDatabase(
  db: Db,
  actor: Actor,
  input: { title: string; csv: string; parentId: string | null; access: AccessMode; sectionId?: string | null },
): Promise<string> {
  const [header, ...body] = parseCsv(input.csv);
  if (!header) throw badRequest(`“${input.title}” is empty.`);
  if (header.length > 200) throw badRequest(`“${input.title}” has too many columns.`);
  if (body.length > 20_000) throw badRequest(`“${input.title}” has more than 20,000 rows. Split it into smaller files.`);
  const columns = header.slice(1).map((name, index) => ({
    id: randomUUID() as string,
    name: name.trim() || `Column ${index + 2}`,
    type: guessType(body.map((row) => row[index + 1] ?? "")),
  }));
  const convert = (type: PropertyType, raw: string): PropertyValue => {
    const value = raw.trim();
    if (!value) return null;
    if (type === "number") return Number(value);
    if (type === "date") return { start: value };
    if (type === "checkbox") return /^(yes|true)$/i.test(value) || null;
    return value;
  };
  return db.transaction(async (tx) => {
    const page = await createPage(tx, actor, { title: input.title, kind: "database", parentId: input.parentId, access: input.access, sectionId: input.sectionId });
    await defineDatabase(tx, page.id, columns, [{ name: "Table", type: "table" }]);
    let position: string | null = null;
    const values = body.map((row) => ({
      parentId: page.id,
      title: (row[0] ?? "").trim().slice(0, 1000),
      position: (position = keyBetween(position, null)),
      ownerId: actor.id,
      createdBy: actor.id,
      updatedBy: actor.id,
      properties: Object.fromEntries(
        columns.map((column, index) => [column.id, convert(column.type, row[index + 1] ?? "")] as const).filter(([, value]) => value !== null),
      ),
    }));
    for (let index = 0; index < values.length; index += 500) await tx.insert(pages).values(values.slice(index, index + 500));
    return page.id;
  });
}
