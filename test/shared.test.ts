import { describe, expect, test } from "vitest";
import { resolveLevel, type AccessNode, type Level } from "../shared/access.ts";
import { applyView, calculate, convertValue, defaultsForView, parseValue, type Property, type Row } from "../shared/database.ts";
import { fromMarkdown, toMarkdown } from "../shared/editor/markdown.ts";
import { plainText } from "../shared/editor/json.ts";
import { keyBetween } from "../shared/order.ts";
import { embedUrl, normalizeUrl, safeUrl } from "../shared/urls.ts";
import { parseCsv, toCsv } from "../server/import.ts";

describe("access", () => {
  const node = (id: string, parentId: string | null, access: AccessNode["access"], ownerId = "owner", workspaceLevel: Level = "edit"): AccessNode => ({ id, parentId, access, ownerId, workspaceLevel });
  const tree = new Map(
    [node("team", null, "workspace"), node("doc", "team", "inherit"), node("secret", "team", "private"), node("below", "secret", "inherit"), node("mine", null, "private")].map((n) => [n.id, n]),
  );
  const level = (id: string, role: "admin" | "member" | "guest", page: string, grants: Record<string, Level> = {}) =>
    resolveLevel({ id, role }, page, (key) => tree.get(key), (key) => grants[key]);

  test("members inherit from the workspace, guests do not", () => {
    expect(level("bob", "member", "doc")).toBe("edit");
    expect(level("bob", "admin", "doc")).toBe("full");
    expect(level("bob", "guest", "doc")).toBeNull();
    expect(level("bob", "guest", "doc", { team: "comment" })).toBe("comment");
  });
  test("a private page inside a shared one stays private, even for admins", () => {
    expect(level("bob", "admin", "below")).toBeNull();
    expect(level("bob", "member", "below", { team: "full" })).toBeNull();
    expect(level("bob", "member", "below", { secret: "view" })).toBe("view");
    expect(level("owner", "member", "below")).toBe("full");
  });
  test("a loop in the tree does not hang", () => {
    const loop = new Map([node("a", "b", "inherit"), node("b", "a", "inherit")].map((n) => [n.id, n]));
    expect(resolveLevel({ id: "x", role: "admin" }, "a", (key) => loop.get(key), () => undefined)).toBeNull();
  });
});

describe("database views", () => {
  const property = (id: string, type: Property["type"], config: Property["config"] = {}): Property => ({ id, name: id, type, config, position: "a0" });
  const status = property("status", "status", {
    options: [
      { id: "todo", name: "Not started", color: "gray" },
      { id: "done", name: "Done", color: "pine" },
    ],
  });
  const props = [status, property("points", "number"), property("due", "date"), property("who", "person"), property("ok", "checkbox")];
  const row = (id: string, properties: Row["properties"], position = id): Row => ({
    id, title: `Row ${id}`, icon: null, cover: null, position, properties,
    createdAt: "2026-01-01T00:00:00Z", createdBy: null, updatedAt: "2026-01-01T00:00:00Z", updatedBy: null,
  });
  const rows = [
    row("a", { status: "done", points: 10, due: { start: "2026-03-01" } }),
    row("b", { status: "todo", points: 2, due: { start: "2026-02-01", end: "2026-02-20" }, ok: true }),
    row("c", { who: ["u1"] }),
  ];
  const lookups = { userName: (id: string) => id, pageTitle: (id: string) => id, now: new Date(2026, 1, 25) };
  const ids = (config: Parameters<typeof applyView>[2]) => applyView(rows, props, config, lookups).map((r) => r.id).join("");

  test("filters", () => {
    expect(ids({ filters: [{ propertyId: "status", operator: "is", value: "done" }] })).toBe("a");
    expect(ids({ filters: [{ propertyId: "status", operator: "is_not", value: "done" }] })).toBe("bc");
    expect(ids({ filters: [{ propertyId: "points", operator: "gte", value: 2 }] })).toBe("ab");
    expect(ids({ filters: [{ propertyId: "due", operator: "is", value: "2026-02-10" }] })).toBe("b");
    expect(ids({ filters: [{ propertyId: "due", operator: "within", value: "next_week" }] })).toBe("a");
    expect(ids({ filters: [{ propertyId: "who", operator: "contains", value: "u1" }] })).toBe("c");
    expect(ids({ filters: [{ propertyId: "ok", operator: "is", value: false }] })).toBe("ac");
    expect(ids({ filters: [{ propertyId: "title", operator: "contains", value: "row B" }] })).toBe("b");
    expect(ids({ filters: [{ propertyId: "status", operator: "empty", value: null }] })).toBe("c");
  });
  test("any, unfinished and orphaned rules", () => {
    const rules = [
      { propertyId: "status", operator: "is" as const, value: "done" },
      { propertyId: "who", operator: "contains" as const, value: "u1" },
    ];
    expect(ids({ filters: rules, match: "any" })).toBe("ac");
    expect(ids({ filters: rules })).toBe("");
    expect(ids({ filters: [{ propertyId: "status", operator: "is", value: null }] })).toBe("abc");
    expect(ids({ filters: [{ propertyId: "deleted", operator: "is", value: "x" }] })).toBe("abc");
  });
  test("sorting puts empty values last in both directions", () => {
    expect(ids({ sorts: [{ propertyId: "points", direction: "asc" }] })).toBe("bac");
    expect(ids({ sorts: [{ propertyId: "points", direction: "desc" }] })).toBe("abc");
    expect(ids({ sorts: [{ propertyId: "status", direction: "asc" }] })).toBe("bac");
  });
  test("calculations and defaults", () => {
    expect(calculate(rows, props[1]!, "sum")).toBe("12");
    expect(calculate(rows, props[1]!, "average")).toBe("6");
    expect(calculate(rows, props[1]!, "percent_filled")).toBe("67%");
    expect(defaultsForView(props, { filters: [{ propertyId: "status", operator: "is", value: "done" }] })).toEqual({ status: "done" });
  });
  test("values are checked", () => {
    expect(parseValue(status, "done")).toBe("done");
    expect(() => parseValue(status, "nope")).toThrow("no such option");
    expect(() => parseValue(props[1]!, "12")).toThrow();
    expect(() => parseValue(props[2]!, { start: "tomorrow" })).toThrow();
    expect(() => parseValue(property("c", "created_time"), "x")).toThrow();
    expect(parseValue(props[3]!, [])).toBeNull();
  });
  test("values follow a change of type", () => {
    const options = [{ id: "x", name: "Done", color: "pine" as const }];
    expect(convertValue("done", status, { type: "text", config: {} })).toBe("Done");
    expect(convertValue("done", status, { type: "multi_select", config: { options } })).toEqual(["x"]);
    expect(convertValue("1,200.5", property("t", "text"), { type: "number", config: {} })).toBe(1200.5);
    expect(convertValue("abc", property("t", "text"), { type: "number", config: {} })).toBeNull();
  });
});

describe("markdown", () => {
  const roundTrip = (source: string) => toMarkdown(fromMarkdown(source)).trim();
  test.each([
    ["heading", "## Title"],
    ["marks", "Some **bold**, *italic*, ~~gone~~ and `code`"],
    ["link", "See [the site](https://example.com/a)"],
    ["nested list", "- one\n  - two\n  - three\n- four"],
    ["ordered list", "3. three\n4. four"],
    ["tasks", "- [ ] open\n- [x] closed"],
    ["quote", "> quoted\n>\n> twice"],
    ["code", "```js\nconst a = `x`;\n```"],
    ["table", "| A | B |\n| --- | --- |\n| 1 | two |"],
    ["rule", "above\n\n---\n\nbelow"],
    ["details", "<details>\n<summary>More</summary>\n\nhidden **text**\n\n</details>"],
    ["math", "$$\na^2 + b^2\n$$"],
    ["image", "![A cat](https://example.com/cat.png)"],
  ])("%s survives a round trip", (_name, source) => expect(roundTrip(source)).toBe(source));

  test("special characters are escaped and come back", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "5 * 3 * 2 [x] _y_ <b> $1 and $2" }] }] };
    expect(plainText(fromMarkdown(toMarkdown(doc)))).toBe("5 * 3 * 2 [x] _y_ <b> $1 and $2");
  });
  test("dangerous links are dropped", () => {
    const json = JSON.stringify(fromMarkdown("[x](javascript:alert(1)) ![y](javascript:alert(1)) <script>alert(1)</script>"));
    expect(json).not.toContain('"href"');
    expect(json).not.toContain('"url"');
    expect(json).not.toContain("<script");
  });
});

test("drawings are pictures in Markdown, and their words can be found", () => {
  const drawing = { type: "drawing", attrs: { fileid: "f1", caption: "Ground floor", text: "Kitchen\nHall", photos: null } };
  const doc = { type: "doc", content: [drawing, { type: "drawing", attrs: { fileid: null, caption: "", text: "" } }] };
  expect(plainText(doc)).toBe("Ground floor\nKitchen\nHall");
  expect(toMarkdown(doc).trim()).toBe("![Ground floor](/files/f1)");
});

describe("helpers", () => {
  test("urls", () => {
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("java\nscript:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,x")).toBeNull();
    expect(safeUrl("//evil.example")).toBeNull();
    expect(safeUrl("/files/1")).toBe("/files/1");
    expect(normalizeUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeUrl("hello")).toBeNull();
    expect(embedUrl("https://www.youtube.com/watch?v=abc123")).toBe("https://www.youtube-nocookie.com/embed/abc123");
  });
  test("positions stay sortable even between equal neighbours", () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    expect(keyBetween(a, b) > a && keyBetween(a, b) < b).toBe(true);
    expect(keyBetween(a, a) > a).toBe(true);
  });
  test("csv", () => {
    const table = [["Name", "Note"], ["a, b", 'say "hi"'], ["two\nlines", ""]];
    expect(parseCsv(toCsv(table))).toEqual(table);
    expect(parseCsv("\uFEFFa,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});
