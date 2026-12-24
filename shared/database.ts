import { z } from "zod";
import { COLORS, type Color } from "./colors.ts";

export const PROPERTY_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "person",
  "checkbox",
  "url",
  "email",
  "phone",
  "relation",
  "created_time",
  "created_by",
  "updated_time",
  "updated_by",
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  text: "Text",
  number: "Number",
  select: "Select",
  multi_select: "Multi-select",
  status: "Status",
  date: "Date",
  person: "Person",
  checkbox: "Checkbox",
  url: "Link",
  email: "Email",
  phone: "Phone",
  relation: "Relation",
  created_time: "Created",
  created_by: "Created by",
  updated_time: "Last edited",
  updated_by: "Last edited by",
};

export const COMPUTED_TYPES: PropertyType[] = ["created_time", "created_by", "updated_time", "updated_by"];

export const STATUS_GROUPS = ["todo", "active", "done"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export const optionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(200),
  color: z.enum(COLORS),
  group: z.enum(STATUS_GROUPS).optional(),
});
export type SelectOption = z.infer<typeof optionSchema>;

export const NUMBER_FORMATS = ["plain", "comma", "percent", "dollar", "euro", "pound"] as const;

export const propertyConfigSchema = z.object({
  options: z.array(optionSchema).max(500).optional(),
  format: z.enum(NUMBER_FORMATS).optional(),
  databaseId: z.uuid().nullable().optional(),
});
export type PropertyConfig = z.infer<typeof propertyConfigSchema>;

export interface Property {
  id: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  position: string;
}

export const DEFAULT_STATUS_OPTIONS: SelectOption[] = [
  { id: "todo", name: "Not started", color: "gray", group: "todo" },
  { id: "active", name: "In progress", color: "sky", group: "active" },
  { id: "done", name: "Done", color: "pine", group: "done" },
];

export interface DateValue {
  /** "2026-03-01", or an ISO timestamp when a time is set. */
  start: string;
  end?: string | null;
}

export type PropertyValue = string | number | boolean | string[] | DateValue | null;

const dateString = z
  .string()
  .max(40)
  .refine((value) => /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value)), "Not a date");

const VALUE_SCHEMAS: Partial<Record<PropertyType, z.ZodType<PropertyValue>>> = {
  text: z.string().max(20_000),
  url: z.string().max(4_000),
  email: z.string().max(500),
  phone: z.string().max(100),
  number: z.number(),
  checkbox: z.boolean(),
  select: z.string().max(64),
  status: z.string().max(64),
  multi_select: z.array(z.string().max(64)).max(200),
  person: z.array(z.uuid()).max(200),
  relation: z.array(z.uuid()).max(1_000),
  date: z.object({ start: dateString, end: dateString.nullable().optional() }),
};

/** Check a value before it is stored. Returns null for "empty", throws when it does not fit the property. */
export function parseValue(property: Pick<Property, "type" | "config" | "name">, value: unknown): PropertyValue {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value) && value.length === 0) return null;
  const schema = VALUE_SCHEMAS[property.type];
  if (!schema) throw new Error(`“${property.name}” is filled in automatically`);
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`That value does not fit “${property.name}”`);
  const known = new Set(property.config.options?.map((option) => option.id));
  if ((property.type === "select" || property.type === "status") && !known.has(result.data as string)) {
    throw new Error(`“${property.name}” has no such option`);
  }
  if (property.type === "multi_select" && (result.data as string[]).some((id) => !known.has(id))) {
    throw new Error(`“${property.name}” has no such option`);
  }
  return result.data;
}

/** Carry a value over when a property changes type. Whatever does not translate becomes empty. */
export function convertValue(
  value: PropertyValue,
  from: Pick<Property, "type" | "config">,
  to: { type: PropertyType; config: PropertyConfig },
): PropertyValue {
  if (value === null || value === undefined) return null;
  const names = (ids: string[]) =>
    ids.map((id) => from.config.options?.find((option) => option.id === id)?.name).filter((name): name is string => !!name);
  const choices = from.type === "multi_select" || from.type === "select" || from.type === "status";
  const labels = choices ? names(Array.isArray(value) ? value : [String(value)]) : [];
  const text = choices
    ? labels.join(", ")
    : from.type === "date"
      ? (value as DateValue).start
      : Array.isArray(value) || typeof value === "object"
        ? ""
        : String(value);
  switch (to.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return text || null;
    case "number": {
      const parsed = Number.parseFloat(text.replace(/,/g, ""));
      return Number.isFinite(parsed) ? parsed : null;
    }
    case "checkbox":
      return value === true || /^(true|yes|done|1)$/i.test(text) ? true : null;
    case "date":
      if (from.type === "date") return value;
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? { start: text } : null;
    case "select":
    case "status": {
      const wanted = (choices ? labels[0] : text)?.toLowerCase();
      return to.config.options?.find((option) => option.name.toLowerCase() === wanted)?.id ?? null;
    }
    case "multi_select": {
      const wanted = (choices ? labels : text.split(",")).map((part) => part.trim().toLowerCase());
      const ids = to.config.options?.filter((option) => wanted.includes(option.name.toLowerCase())).map((option) => option.id);
      return ids?.length ? ids : null;
    }
    default:
      return null;
  }
}

/** Options to create when turning free text into a select, one per distinct value. */
export function optionsFromValues(values: string[]): SelectOption[] {
  const distinct = [...new Set(values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean))];
  return distinct.slice(0, 100).map((name, index) => ({
    id: `o${index}_${Math.random().toString(36).slice(2, 8)}`,
    name: name.slice(0, 200),
    color: COLORS[1 + (index % (COLORS.length - 1))] as Color,
  }));
}

export interface Row {
  id: string;
  title: string;
  icon: string | null;
  cover: string | null;
  position: string;
  properties: Record<string, PropertyValue>;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export const VIEW_TYPES = ["table", "board", "list", "gallery", "calendar"] as const;
export type ViewType = (typeof VIEW_TYPES)[number];

/** The page title behaves like a property in filters and sorts. */
export const TITLE_ID = "title";

export const FILTER_OPERATORS = [
  "contains",
  "not_contains",
  "is",
  "is_not",
  "gt",
  "gte",
  "lt",
  "lte",
  "before",
  "after",
  "within",
  "empty",
  "not_empty",
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  contains: "contains",
  not_contains: "does not contain",
  is: "is",
  is_not: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  before: "is before",
  after: "is after",
  within: "is within",
  empty: "is empty",
  not_empty: "is not empty",
};

export const RELATIVE_RANGES = ["today", "past_week", "past_month", "next_week", "next_month"] as const;
export type RelativeRange = (typeof RELATIVE_RANGES)[number];
export const RELATIVE_RANGE_LABELS: Record<RelativeRange, string> = {
  today: "today",
  past_week: "the past week",
  past_month: "the past month",
  next_week: "the next week",
  next_month: "the next month",
};

export function operatorsFor(type: PropertyType | "title"): FilterOperator[] {
  switch (type) {
    case "number":
      return ["is", "is_not", "gt", "gte", "lt", "lte", "empty", "not_empty"];
    case "checkbox":
      return ["is"];
    case "select":
    case "status":
      return ["is", "is_not", "empty", "not_empty"];
    case "multi_select":
    case "person":
    case "relation":
    case "created_by":
    case "updated_by":
      return ["contains", "not_contains", "empty", "not_empty"];
    case "date":
    case "created_time":
    case "updated_time":
      return ["is", "before", "after", "within", "empty", "not_empty"];
    default:
      return ["contains", "not_contains", "is", "is_not", "empty", "not_empty"];
  }
}

export const filterRuleSchema = z.object({
  propertyId: z.string().max(64),
  operator: z.enum(FILTER_OPERATORS),
  value: z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]),
});
export type FilterRule = z.infer<typeof filterRuleSchema>;

export const CALCULATIONS = ["count", "filled", "empty", "percent_filled", "sum", "average", "min", "max"] as const;
export type Calculation = (typeof CALCULATIONS)[number];
export const CALCULATION_LABELS: Record<Calculation, string> = {
  count: "Count",
  filled: "Filled",
  empty: "Empty",
  percent_filled: "Percent filled",
  sum: "Sum",
  average: "Average",
  min: "Lowest",
  max: "Highest",
};

export const viewConfigSchema = z.object({
  match: z.enum(["all", "any"]).optional(),
  filters: z.array(filterRuleSchema).max(50).optional(),
  sorts: z
    .array(z.object({ propertyId: z.string().max(64), direction: z.enum(["asc", "desc"]) }))
    .max(20)
    .optional(),
  groupBy: z.string().max(64).nullable().optional(),
  dateBy: z.string().max(64).nullable().optional(),
  hidden: z.array(z.string().max(64)).max(500).optional(),
  widths: z.record(z.string().max(64), z.number().min(60).max(1200)).optional(),
  wrap: z.boolean().optional(),
  calculations: z.record(z.string().max(64), z.enum(CALCULATIONS)).optional(),
});
export type ViewConfig = z.infer<typeof viewConfigSchema>;

export interface View {
  id: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: string;
}

/** Everything the filter and sort engine needs to turn ids into words. */
export interface Lookups {
  userName: (id: string) => string;
  pageTitle: (id: string) => string;
  /** Injected so tests are stable. */
  now?: Date;
}

export function rawValue(row: Row, property: Pick<Property, "id" | "type"> | typeof TITLE_ID): PropertyValue {
  if (property === TITLE_ID) return row.title || null;
  switch (property.type) {
    case "created_time":
      return { start: row.createdAt };
    case "updated_time":
      return { start: row.updatedAt };
    case "created_by":
      return row.createdBy ? [row.createdBy] : null;
    case "updated_by":
      return row.updatedBy ? [row.updatedBy] : null;
    default:
      return row.properties[property.id] ?? null;
  }
}

export function isEmpty(value: PropertyValue): boolean {
  return value === null || value === undefined || value === "" || value === false || (Array.isArray(value) && value.length === 0);
}

const pad = (n: number) => String(n).padStart(2, "0");
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** The local calendar day of a stored date. */
export function dayOf(value: string): string {
  return value.length === 10 ? value : dayKey(new Date(value));
}

export function formatNumber(value: number, format: PropertyConfig["format"]): string {
  switch (format) {
    case "comma":
      return value.toLocaleString("en-US");
    case "percent":
      return `${+(value * 100).toFixed(4)}%`;
    case "dollar":
      return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
    case "euro":
      return value.toLocaleString("en-IE", { style: "currency", currency: "EUR" });
    case "pound":
      return value.toLocaleString("en-GB", { style: "currency", currency: "GBP" });
    default:
      return String(+value.toFixed(10));
  }
}

/** A plain-text rendering of a value, used for search, export and text filters. */
export function valueText(property: Property, value: PropertyValue, lookups: Lookups): string {
  if (value === null || value === undefined) return "";
  const option = (id: string) => property.config.options?.find((entry) => entry.id === id)?.name ?? "";
  switch (property.type) {
    case "select":
    case "status":
      return option(value as string);
    case "multi_select":
      return (value as string[]).map(option).filter(Boolean).join(", ");
    case "person":
    case "created_by":
    case "updated_by":
      return (value as string[]).map(lookups.userName).filter(Boolean).join(", ");
    case "relation":
      return (value as string[]).map(lookups.pageTitle).filter(Boolean).join(", ");
    case "date":
    case "created_time":
    case "updated_time": {
      const date = value as DateValue;
      return date.end ? `${date.start} to ${date.end}` : date.start;
    }
    case "number":
      return formatNumber(value as number, property.config.format);
    case "checkbox":
      return value ? "Yes" : "No";
    default:
      return String(value);
  }
}

function matches(row: Row, rule: FilterRule, property: Property | undefined, lookups: Lookups): boolean {
  if (rule.propertyId !== TITLE_ID && !property) return true;
  const value = rawValue(row, property ?? TITLE_ID);
  if (rule.operator === "empty") return isEmpty(value);
  if (rule.operator === "not_empty") return !isEmpty(value);
  const type = property?.type ?? "title";
  if (type === "checkbox") return Boolean(value) === (rule.value === true || rule.value === "true");
  // A rule that has not been filled in yet should not hide everything.
  if (rule.value === null || rule.value === "") return true;

  switch (type) {
    case "number": {
      const target = Number(rule.value);
      if (Number.isNaN(target)) return true;
      if (typeof value !== "number") return rule.operator === "is_not";
      switch (rule.operator) {
        case "is":
          return value === target;
        case "is_not":
          return value !== target;
        case "gt":
          return value > target;
        case "gte":
          return value >= target;
        case "lt":
          return value < target;
        case "lte":
          return value <= target;
        default:
          return true;
      }
    }
    case "select":
    case "status":
      return rule.operator === "is_not" ? value !== rule.value : value === rule.value;
    case "multi_select":
    case "person":
    case "relation":
    case "created_by":
    case "updated_by": {
      const has = Array.isArray(value) && value.includes(String(rule.value));
      return rule.operator === "not_contains" ? !has : has;
    }
    case "date":
    case "created_time":
    case "updated_time": {
      if (!value) return false;
      const date = value as DateValue;
      const start = dayOf(date.start);
      const end = date.end ? dayOf(date.end) : start;
      if (rule.operator === "within") {
        const [from, to] = relativeRange(rule.value as RelativeRange, lookups.now ?? new Date());
        return start <= to && end >= from;
      }
      const target = String(rule.value);
      if (rule.operator === "before") return start < target;
      if (rule.operator === "after") return end > target;
      return start <= target && target <= end;
    }
    default: {
      const text = String(value ?? "").toLowerCase();
      const target = String(rule.value).toLowerCase();
      switch (rule.operator) {
        case "is":
          return text === target;
        case "is_not":
          return text !== target;
        case "not_contains":
          return !text.includes(target);
        default:
          return text.includes(target);
      }
    }
  }
}

export function relativeRange(range: RelativeRange, now: Date): [string, string] {
  const shift = (days: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  switch (range) {
    case "past_week":
      return [shift(-7), shift(0)];
    case "past_month":
      return [shift(-30), shift(0)];
    case "next_week":
      return [shift(0), shift(7)];
    case "next_month":
      return [shift(0), shift(30)];
    default:
      return [shift(0), shift(0)];
  }
}

function compare(a: Row, b: Row, property: Property | undefined, lookups: Lookups): number {
  const left = rawValue(a, property ?? TITLE_ID);
  const right = rawValue(b, property ?? TITLE_ID);
  switch (property?.type) {
    case "number":
      return (left as number) - (right as number);
    case "checkbox":
      return Number(Boolean(left)) - Number(Boolean(right));
    case "select":
    case "status": {
      const index = (id: PropertyValue) => property.config.options?.findIndex((option) => option.id === id) ?? -1;
      return index(left) - index(right);
    }
    case "date":
    case "created_time":
    case "updated_time":
      return Date.parse((left as DateValue).start) - Date.parse((right as DateValue).start);
    default: {
      const text = (value: PropertyValue) => (property ? valueText(property, value, lookups) : String(value ?? ""));
      return text(left).localeCompare(text(right), undefined, { numeric: true, sensitivity: "base" });
    }
  }
}

/** Apply a view's filters and sorts. Empty values always sort last. */
export function applyView(rows: Row[], properties: Property[], config: ViewConfig, lookups: Lookups): Row[] {
  const byId = new Map(properties.map((property) => [property.id, property]));
  const filters = config.filters ?? [];
  const sorts = (config.sorts ?? []).filter((sort) => sort.propertyId === TITLE_ID || byId.has(sort.propertyId));
  const test = (row: Row) => {
    const check = (rule: FilterRule) => matches(row, rule, byId.get(rule.propertyId), lookups);
    return config.match === "any" ? filters.some(check) : filters.every(check);
  };
  const result = filters.length ? rows.filter(test) : [...rows];
  const manual = (a: Row, b: Row) =>
    a.position === b.position ? (a.id < b.id ? -1 : 1) : a.position < b.position ? -1 : 1;
  return result.sort((a, b) => {
    for (const sort of sorts) {
      const property = byId.get(sort.propertyId);
      const blank = (row: Row) => property?.type !== "checkbox" && isEmpty(rawValue(row, property ?? TITLE_ID));
      const [emptyA, emptyB] = [blank(a), blank(b)];
      if (emptyA || emptyB) {
        if (emptyA && emptyB) continue;
        return emptyA ? 1 : -1;
      }
      const order = compare(a, b, property, lookups);
      if (order) return sort.direction === "desc" ? -order : order;
    }
    return manual(a, b);
  });
}

export function calculate(rows: Row[], property: Property | typeof TITLE_ID, calculation: Calculation): string {
  const values = rows.map((row) => rawValue(row, property));
  const filled = values.filter((value) => !isEmpty(value));
  const format = property === TITLE_ID ? undefined : property.config.format;
  switch (calculation) {
    case "count":
      return String(rows.length);
    case "filled":
      return String(filled.length);
    case "empty":
      return String(rows.length - filled.length);
    case "percent_filled":
      return rows.length ? `${Math.round((filled.length / rows.length) * 100)}%` : "0%";
    default: {
      const numbers = values.filter((value): value is number => typeof value === "number");
      if (!numbers.length) return "–";
      const sum = numbers.reduce((total, value) => total + value, 0);
      if (calculation === "sum") return formatNumber(sum, format);
      if (calculation === "average") return formatNumber(+(sum / numbers.length).toFixed(2), format);
      return formatNumber(numbers.reduce((a, b) => (calculation === "min" ? Math.min(a, b) : Math.max(a, b))), format);
    }
  }
}

/** Values a new row needs so that it shows up in a filtered view. */
export function defaultsForView(properties: Property[], config: ViewConfig): Record<string, PropertyValue> {
  const values: Record<string, PropertyValue> = {};
  if (config.match === "any") return values;
  for (const rule of config.filters ?? []) {
    const property = properties.find((entry) => entry.id === rule.propertyId);
    if (!property || rule.value === null || rule.value === "") continue;
    if (rule.operator === "is" && ["select", "status", "checkbox", "text"].includes(property.type)) {
      values[property.id] = property.type === "checkbox" ? rule.value === true || rule.value === "true" : rule.value;
    }
    if (rule.operator === "is" && property.type === "date") values[property.id] = { start: String(rule.value) };
    if (rule.operator === "is" && property.type === "number") values[property.id] = Number(rule.value);
    if (rule.operator === "contains" && ["multi_select", "person", "relation"].includes(property.type)) {
      values[property.id] = [String(rule.value)];
    }
  }
  return values;
}
