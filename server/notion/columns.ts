import { DEFAULT_STATUS_OPTIONS, parseValue, type NUMBER_FORMATS, type DateValue, type PropertyConfig, type PropertyType, type PropertyValue, type StatusGroup } from "../../shared/database.ts";
import { newId } from "../imports/write.ts";
import type { Cell } from "./archive.ts";
import { colorOf } from "./convert.ts";
import type { Ref } from "./html.ts";

export interface ColumnContext {
  /** The page a cell links to, and the database it is a row of. */
  row: (ref: Ref) => { id: string; databaseId: string | null } | undefined;
  person: (name: string) => string | undefined;
  date: (text: string) => DateValue | null;
}
export interface Column {
  id: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
}
type NumberFormat = (typeof NUMBER_FORMATS)[number];

const PLAIN: Record<string, PropertyType> = { url: "url", email: "email", phonenumber: "phone" };
/** Calculated by Notion. Only their last result is in the export. */
export const isCalculated = (type: string) => type === "formula" || type === "rollup";

const FORMATS: [RegExp, NumberFormat][] = [[/^-?\$/, "dollar"], [/^-?€/, "euro"], [/^-?£/, "pound"], [/%$/, "percent"], [/\d,\d{3}/, "comma"]];
function readNumber(text: string): { value: number; format: NumberFormat } | null {
  const digits = text.replace(/[^\d.,eE+-]/g, "").replace(/,(?=\d{3}(\D|$))/g, "");
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(digits)) return null;
  const format = FORMATS.find(([pattern]) => pattern.test(text))?.[1] ?? "plain";
  return { value: format === "percent" ? Number((Number(digits) / 100).toPrecision(15)) : Number(digits), format };
}

const NOT_YET = /^(not|no|nicht|non|não|niet|sin|to.?do|backlog|pend|planned|offen|à faire|por hacer|a fazer|da fare)\b|^pend/i;
const OVER = /^(done|complet|finish|closed|shipped|cancel|archiv|hech[oa]|terminad|finaliz|entregad|fertig|erledigt|abgeschlossen|terminé|fini|feit[oa]|conclu|fatto|klaar|voltooid)/i;
/** The export does not say which group a status is in. Its name tells more than its color, which people choose freely. */
function groupOf(name: string, color: string, all: string[]): StatusGroup {
  if (NOT_YET.test(name)) return "todo";
  if (OVER.test(name)) return "done";
  if (colorOf(color) === "gray") return "todo";
  return colorOf(color) === "moss" && !all.some((other) => OVER.test(other)) ? "done" : "active";
}

/**
 * Make a property out of a column in Notion, with the value for each of its rows. When a single value does not
 * fit the type, the whole column becomes text, so that nothing gets lost.
 */
export function makeColumn(name: string, type: string, cells: (Cell | undefined)[], ctx: ColumnContext): { column: Column; values: PropertyValue[]; asText: boolean } {
  const column = (kind: PropertyType, config: PropertyConfig = {}): Column => ({ id: newId(), name: name.slice(0, 200) || "Untitled", type: kind, config });
  const isEmpty = (cell: Cell | undefined): cell is undefined => !cell || (!cell.text && !cell.options.length && cell.checked === null && !cell.links.length);
  const filled = cells.filter((cell) => !isEmpty(cell)) as Cell[];

  const typed = (): { column: Column; values: PropertyValue[] } | null => {
    /** Null as soon as one of the cells does not fit. */
    const read = <T>(convert: (cell: Cell) => T | null): (T | null)[] | null => {
      const values = cells.map((cell) => (isEmpty(cell) ? null : { value: convert(cell!) }));
      return values.some((entry) => entry && entry.value === null) ? null : values.map((entry) => entry?.value ?? null);
    };
    const make = (kind: PropertyType, values: PropertyValue[] | null, config: PropertyConfig = {}) => (values ? { column: column(kind, config), values } : null);

    if (type === "number" || (isCalculated(type) && filled.length)) {
      const numbers = read((cell) => readNumber(cell.text));
      if (numbers) {
        const formats = new Set(numbers.flatMap((entry) => (entry ? [entry.format] : [])));
        // “1,000” and “5” are of the same format.
        if (formats.has("comma")) formats.delete("plain");
        const format = formats.size === 1 ? [...formats][0]! : "plain";
        if (type === "number" ? !formats.has("percent") || formats.size === 1 : formats.size === 1) return make("number", numbers.map((entry) => entry?.value ?? null), format === "plain" ? {} : { format });
      }
      if (type === "number") return null;
    }
    if (type === "checkbox" || (isCalculated(type) && filled.length && filled.every((cell) => cell.checked !== null))) return make("checkbox", cells.map((cell) => cell?.checked || null));
    if (PLAIN[type]) return make(PLAIN[type], read((cell) => (type === "url" ? (cell.links[0]?.ref.url ?? cell.text) : cell.text)));
    if (type === "select" || type === "multiselect" || type === "status") {
      const options = new Map<string, { id: string; name: string; color: string }>();
      for (const cell of filled) for (const option of cell.options) if (!options.has(option.name)) options.set(option.name, { id: newId(), ...option });
      if (options.size > 500) return null;
      const known = [...options.values()].map(({ id, name: label, color }) => ({ id, name: label.slice(0, 200), color: colorOf(color), ...(type === "status" ? { group: groupOf(label, color, [...options.keys()]) } : {}) }));
      const ids = read((cell) => (cell.options.length ? cell.options.map((option) => options.get(option.name)!.id) : null));
      if (!ids) return null;
      if (type === "multiselect") return make("multi_select", ids, { options: known });
      if (ids.some((entry) => entry && entry.length > 1)) return null;
      const order = { todo: 0, active: 1, done: 2 };
      if (type === "status") known.sort((a, b) => order[a.group!] - order[b.group!]);
      return make(type, ids.map((entry) => entry?.[0] ?? null), { options: known.length || type === "select" ? known : DEFAULT_STATUS_OPTIONS });
    }
    if (type === "date") return make("date", read((cell) => ctx.date(cell.text)));
    if (type === "person") {
      return make("person", read((cell) => {
        const ids = cell.people.map(ctx.person);
        return ids.length && ids.every((id) => id) ? [...new Set(ids as string[])] : null;
      }));
    }
    if (type === "relation") {
      const targets = read((cell) => {
        const rows = cell.links.map((entry) => ctx.row(entry.ref));
        return rows.length && rows.every((row) => row?.databaseId) ? rows.map((row) => row!) : null;
      });
      const databases = new Set(targets?.flatMap((rows) => rows?.map((row) => row.databaseId) ?? []));
      if (!targets || databases.size > 1) return null;
      return make("relation", targets.map((rows) => rows && [...new Set(rows.map((row) => row.id))]), { databaseId: [...databases][0] ?? null });
    }
    return null;
  };

  const found = typed();
  if (found) {
    try {
      const values = found.values.map((value) => parseValue(found.column, value));
      return { column: found.column, values, asText: false };
    } catch {
      // Too long, or not valid after all. Text takes everything.
    }
  }
  const text = (cell: Cell) => (cell.options.length ? cell.options.map((option) => option.name) : cell.people.length > 1 ? cell.people : cell.links.length > 1 ? cell.links.map((entry) => entry.text) : [cell.checked === null ? cell.text : cell.checked ? "Yes" : "No"]).join(", ").slice(0, 20_000);
  return { column: column("text"), values: cells.map((cell) => (isEmpty(cell) ? null : text(cell!) || null)), asText: !["text", "", "formula", "rollup"].includes(type) };
}
