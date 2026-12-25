import { isNull } from "drizzle-orm";
import { COMPUTED_TYPES, parseValue, rawValue, valueText, type DateValue, type Property, type PropertyValue, type Row } from "../../shared/database.ts";
import { users, type Db } from "../db/index.ts";
import { badRequest } from "../lib/errors.ts";
import type { Reached } from "./reach.ts";

/** Which of these pages the app may open. */
export type Reach = (ids: string[]) => Promise<Map<string, Reached>>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}/.test(value);

/** Values as apps see them: words instead of ids, so that they can send the same back. */
export async function describeRows(db: Db, reach: Reach, properties: Property[], rows: Row[]): Promise<Record<string, unknown>[]> {
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((user) => [user.id, user.name]));
  const relations = properties.filter((property) => property.type === "relation");
  const related = await reach(rows.flatMap((row) => relations.flatMap((property) => (row.properties[property.id] as string[] | null) ?? [])));
  const lookups = { userName: (id: string) => names.get(id) ?? "", pageTitle: (id: string) => related.get(id)?.title ?? "" };
  return rows.map((row) =>
    Object.fromEntries(
      properties.map((property) => {
        const value = rawValue(row, property);
        if (property.type === "checkbox") return [property.name, value === true];
        if (value === null || value === undefined) return [property.name, null];
        if (property.type === "number") return [property.name, value];
        if (property.type === "relation") return [property.name, (value as string[]).flatMap((id) => related.get(id) ?? []).map(({ id, title }) => ({ id, title }))];
        return [property.name, valueText(property, value, lookups)];
      }),
    ),
  );
}

export const describeProperties = (properties: Property[]) =>
  properties.map(({ name, type, config }) => ({
    name,
    type,
    ...(config.options ? { options: config.options.map((option) => option.name) } : {}),
    ...(COMPUTED_TYPES.includes(type) ? { filledInAutomatically: true } : {}),
  }));

/** The other way round: values by the name of their property, turned into what is stored. */
export async function readValues(db: Db, reach: Reach, properties: Property[], input: Record<string, unknown>, current: Record<string, PropertyValue> = {}): Promise<Record<string, PropertyValue>> {
  const result: Record<string, PropertyValue> = {};
  for (const [name, given] of Object.entries(input)) {
    const property = properties.find((entry) => same(entry.name, name));
    if (!property) throw badRequest(`There is no property called “${name}”. There are: ${properties.map((entry) => entry.name).join(", ") || "none"}.`);
    try {
      result[property.id] = parseValue(property, given === null || given === "" ? null : await convert(db, reach, property, given, current[property.id] ?? null));
    } catch (error) {
      throw badRequest((error as Error).message);
    }
  }
  return result;
}

async function convert(db: Db, reach: Reach, property: Property, given: unknown, current: PropertyValue): Promise<unknown> {
  const list = (Array.isArray(given) ? given : String(given).split(",")).map((entry) => String(entry).trim()).filter(Boolean);
  const option = (name: string) => {
    const found = property.config.options?.find((entry) => same(entry.name, name));
    if (!found) throw new Error(`“${property.name}” has no option “${name}”. There are: ${property.config.options?.map((entry) => entry.name).join(", ") || "none"}.`);
    return found.id;
  };
  switch (property.type) {
    case "number":
      return typeof given === "string" && given.trim() && Number.isFinite(Number(given)) ? Number(given) : given;
    case "checkbox":
      return typeof given === "string" ? /^(yes|true)$/i.test(given.trim()) || (/^(no|false)$/i.test(given.trim()) ? null : given) : given || null;
    case "select":
    case "status":
      return option(String(given));
    case "multi_select":
      return [...new Set(list.map(option))];
    case "date": {
      if (typeof given !== "string") return given;
      const [start = "", end] = given.split(/\s+to\s+/);
      if (!isDay(start) || (end !== undefined && !isDay(end))) throw new Error(`“${property.name}” needs a date such as 2026-03-01, or two of them: 2026-03-01 to 2026-03-05.`);
      return { start, ...(end ? { end } : {}) } satisfies DateValue;
    }
    case "person": {
      const people = await db.select({ id: users.id, name: users.name }).from(users).where(isNull(users.deactivatedAt));
      return list.map((name) => {
        const found = people.filter((person) => same(person.name, name));
        if (found.length !== 1) throw new Error(found.length ? `There is more than one person called “${name}”.` : `There is nobody called “${name}”.`);
        return found[0]!.id;
      });
    }
    case "relation": {
      const wanted = (Array.isArray(given) ? given : list).map((entry) => (typeof entry === "object" && entry ? String((entry as { id?: unknown }).id) : String(entry)));
      if (wanted.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) throw new Error(`“${property.name}” needs the ids of pages.`);
      const before = (current as string[] | null) ?? [];
      const reached = await reach([...wanted, ...before]);
      const allowed = (id: string) => reached.has(id) && (!property.config.databaseId || reached.get(id)!.parentId === property.config.databaseId);
      const wrong = wanted.find((id) => !allowed(id));
      if (wrong) throw new Error(`The page ${wrong} cannot be used in “${property.name}”.`);
      // Those the app cannot see stay, because it cannot know that it is removing them.
      return [...wanted, ...before.filter((id) => !reached.has(id))];
    }
    default:
      return typeof given === "object" ? given : String(given);
  }
}
