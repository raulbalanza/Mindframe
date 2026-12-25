import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { DateValue, PropertyValue } from "../shared/database.ts";
import { walk, type JsonNode } from "../shared/editor/json.ts";
import { toMarkdown } from "../shared/editor/markdown.ts";
import { daysComeFirst, readDate } from "../server/notion/dates.ts";
import { startServer, type TestServer } from "./harness.ts";
import { box, EXPORT, id, inline, inParts, link, pack, page, status, table, tag, time, user } from "./notion-export.ts";

type Person = Pick<Awaited<ReturnType<TestServer["join"]>>, "api" | "request">;
let s: TestServer;
let ada: Person;
let bob: Person & { id: string };
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  bob = await s.join("Bob");
});
afterAll(() => s.stop());

const send = (who: Person, zip: Uint8Array, choices: Record<string, string> = {}) =>
  who.request("POST", `/import/notion?${new URLSearchParams({ zone: "Europe/Madrid", ...choices })}`, {
    headers: { "content-type": "multipart/form-data; boundary=XX" },
    body: Buffer.concat([Buffer.from('--XX\r\nContent-Disposition: form-data; name="file"; filename="export.zip"\r\nContent-Type: application/zip\r\n\r\n'), zip, Buffer.from("\r\n--XX--\r\n")]),
  });
const finish = async () => {
  for (;;) {
    const state = await ada.api.imports.status.query();
    if (state.state !== "running") return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const bring = async (zip: Uint8Array, choices?: Record<string, string>) => {
  const response = await send(ada, zip, choices);
  expect([response.statusCode, response.body]).toEqual([202, "{}"]);
  const state = await finish();
  if (state.state !== "done") throw new Error(JSON.stringify(state));
  const tree = await ada.api.pages.tree.query();
  /** Only what this import added. */
  const added = new Set(state.result.top.map((entry) => entry.id));
  for (let size = -1; size !== added.size; ) {
    size = added.size;
    for (const entry of tree) if (entry.parentId && added.has(entry.parentId)) added.add(entry.id);
  }
  return { result: state.result, tree: tree.filter((entry) => added.has(entry.id)), notes: state.result.notes.join("\n") };
};
const nodes = (node: JsonNode, type: string) => {
  const found: JsonNode[] = [];
  walk(node, (child) => void (child.type === type && found.push(child)));
  return found;
};
const read = async (pageId: string) => (await s.app.docs.read(pageId)) as JsonNode;

describe("a whole export", () => {
  let result: Awaited<ReturnType<typeof bring>>["result"];
  let tree: Awaited<ReturnType<typeof bring>>["tree"];
  let notes: string;
  /** Pages of the tree, and rows of databases, which are not in it. */
  const known: { id: string; title: string }[] = [];
  const named = (title: string) => known.find((entry) => entry.title === title)!;
  beforeAll(async () => {
    ({ result, tree, notes } = await bring(inParts(EXPORT)));
    known.push(...tree);
    for (const { id: pageId, kind } of tree) if (kind === "database") known.push(...(await ada.api.databases.get.query({ id: pageId })).rows);
  });

  test("folders become the tree, in the order of the export", () => {
    expect(result.top.map(({ title, icon, kind, private: hidden }) => [title, icon, kind, hidden])).toEqual([["Handbook", "📘", "page", false], ["Private & Shared", null, "page", true]]);
    const inside = (title: string) => tree.filter((entry) => entry.parentId === named(title).id).sort((a, b) => (a.position < b.position ? -1 : 1)).map((entry) => entry.title);
    expect(inside("Handbook")).toEqual(["Guide to a very long name", "People", "Tasks"]);
    expect(inside("Private & Shared")).toEqual(["Diary"]);
    expect(inside("Diary")).toEqual(["Monday"]);
    expect(result.pages).toBe(12);
    expect(result.files).toBe(4);
  });

  test("what was private stays out of sight", async () => {
    const seen = (await bob.api.pages.tree.query()).map((entry) => entry.title);
    expect(seen).toContain("Handbook");
    expect(seen).not.toContain("Private & Shared");
    expect(seen).not.toContain("Diary");
    await expect(bob.api.pages.get.query({ id: named("Diary").id })).rejects.toThrow();
  });

  test("text and blocks", async () => {
    const doc = await read(named("Handbook").id);
    expect(nodes(doc, "heading").map((node) => node.attrs!.level)).toEqual([1, 2, 3]);
    expect(nodes(doc, "heading")[1]!.attrs!.ink).toBe("rose");
    const markdown = toMarkdown(doc);
    for (const text of ["**bold**", "~~gone~~", "`code`", "Below it", "[site](https://example.com/)", "Hidden words", "Column F", "Wrapped", "> Quoted"]) expect(markdown).toContain(text);
    const marks = nodes(doc, "text").flatMap((node) => (node.marks ?? []).map((mark) => [node.text, mark.type, mark.attrs?.color]));
    expect(marks).toContainEqual(["blue", "ink", "sky"]);
    expect(marks).toContainEqual(["marked", "wash", "ochre"]);
    expect(marks).toContainEqual(["under", "underline", undefined]);

    const [bullets] = nodes(doc, "bulletList");
    expect(bullets!.content).toHaveLength(2);
    expect(nodes(doc, "orderedList").map((node) => node.content!.length)).toEqual([2]);
    expect(nodes(doc, "taskItem").map((node) => [node.attrs!.checked, node.content![0]!.content![0]!.text])).toEqual([[true, "Done it"], [false, "Open"]]);
    expect(nodes(doc, "details")).toHaveLength(2);
    expect(nodes(doc, "callout")[0]!.attrs).toMatchObject({ emoji: "🌱", color: "moss" });
    expect(nodes(doc, "blockMath")[0]!.attrs!.latex).toBe("a^2");
    expect(nodes(doc, "inlineMath")[0]!.attrs!.latex).toBe("x_1");
    expect(nodes(doc, "codeBlock")[0]).toMatchObject({ attrs: { language: "javascript" }, content: [{ text: "const a = 1;\n\nlet b;" }] });
    expect(nodes(doc, "columns").map((node) => node.content!.length)).toEqual([4, 2]);
    expect(nodes(doc, "tableHeader")).toHaveLength(2);
    expect(nodes(doc, "embed")[0]!.attrs!.url).toContain("youtube.com");
    expect(nodes(doc, "tableOfContents")).toHaveLength(1);
    expect(markdown).toContain("[Front desk guide](https://example.org/guide)");
    // The empty line that somebody made is there, those that come from the HTML are not. The last one is on every page.
    expect(doc.content!.slice(0, -1).filter((node) => node.type === "paragraph" && !node.content)).toHaveLength(1);
  });

  test("files, covers, links, people and dates", async () => {
    const doc = await read(named("Handbook").id);
    const [image] = nodes(doc, "imageBlock");
    expect(image!.attrs).toMatchObject({ width: 240, caption: "The desk" });
    expect((await bob.request("GET", `/files/${image!.attrs!.fileid as string}`)).statusCode).toBe(200);
    expect(nodes(doc, "fileBlock").map((node) => node.attrs!.name)).toEqual(["plan.pdf"]);
    const cover = (await ada.api.pages.get.query({ id: named("Handbook").id })).cover!;
    expect((await bob.request("GET", `/files/${cover.slice(5)}`)).headers["content-type"]).toBe("image/png");

    const mentions = nodes(doc, "mention").map((node) => [node.attrs!.kind, node.attrs!.target]);
    expect(mentions).toContainEqual(["user", bob.id]);
    expect(mentions).toContainEqual(["date", "2026-03-01"]);
    expect(mentions).toContainEqual(["page", named("Write the plan").id]);
    expect(nodes(doc, "text").flatMap((node) => (node.marks ?? []).map((mark) => mark.attrs?.href))).toContain(`/p/${named("Guide to a very long name").id}`);
    expect(nodes(doc, "subpage")[0]!.attrs!.pageid).toBe(named("Guide to a very long name").id);
    expect(notes).toContain("missing.zip");
    expect(notes).toContain("Nobody Known");
    expect(notes).toContain("not in the export, and became plain text");
    expect(notes).toMatch(/Only emoji can be the icon.*Guide/);
  });

  test("a database keeps its types and values", async () => {
    const { properties, rows } = await ada.api.databases.get.query({ id: named("Tasks").id });
    const column = (name: string) => properties.find((property) => property.name === name)!;
    expect(properties.map(({ name, type }) => [name, type])).toEqual([
      ["State", "status"], ["Tags", "multi_select"], ["Cost", "number"], ["Share", "number"], ["Due", "date"], ["Owner", "person"], ["Ready", "checkbox"], ["With", "relation"], ["Total", "number"],
      ["Added", "created_time"], ["Site", "url"], ["Size", "select"], ["Guests", "text"], ["Remark", "text"],
    ]);
    expect(rows.map((row) => row.title)).toEqual(["Write the plan", "Ship it", "Filtered out"]);
    const value = (row: number, name: string) => rows[row]!.properties[column(name).id] as PropertyValue;
    const option = (row: number, name: string) => [value(row, name)].flat().map((entry) => column(name).config.options!.find((known) => known.id === entry)!);
    expect(option(0, "State")[0]).toMatchObject({ name: "In progress", color: "sky", group: "active" });
    expect(option(1, "State")[0]).toMatchObject({ name: "Done", group: "done" });
    expect(option(2, "State")[0]).toMatchObject({ name: "Later", group: "todo" });
    expect(option(0, "Tags").map((entry) => [entry.name, entry.color])).toEqual([["Red one", "rose"], ["Plain", "gray"]]);
    expect([value(0, "Cost"), column("Cost").config.format]).toEqual([1234.5, "dollar"]);
    expect([value(0, "Share"), column("Share").config.format]).toEqual([0.15, "percent"]);
    // Ten in the morning in Madrid.
    const due = value(0, "Due") as DateValue;
    expect([new Date(due.start).toISOString(), new Date(due.end!).toISOString()]).toEqual(["2026-03-01T09:00:00.000Z", "2026-03-01T10:30:00.000Z"]);
    expect(value(1, "Due")).toEqual({ start: "2026-03-02" });
    expect(value(0, "Owner")).toEqual([bob.id]);
    expect([value(0, "Ready"), value(1, "Ready") ?? null]).toEqual([true, null]);
    expect(value(0, "With")).toEqual([named("Kim").id]);
    expect(column("With").config.databaseId).toBe(named("People").id);
    expect(value(0, "Total")).toBe(42);
    expect(value(0, "Site")).toBe("https://example.com/a");
    expect(value(0, "Guests")).toBe("Bob, Stranger");
    expect(value(2, "Remark")).toBe("Only here");
    expect(new Date(rows[0]!.createdAt).toISOString()).toBe("2026-01-05T08:15:00.000Z");
    expect(notes).toContain("Total in Tasks");
    expect(notes).toContain("Guests in Tasks");
    expect(notes).toContain("Stranger");
  });

  test("files of a property go to the page of the row", async () => {
    const doc = await read(named("Write the plan").id);
    expect(nodes(doc, "fileBlock").map((node) => node.attrs!.name)).toEqual(["notes.pdf"]);
    expect(notes).toMatch(/no property for files.*Write the plan/);
  });

  test("a database inside a page stands there, and another view of one is no copy", async () => {
    expect(nodes(await read(named("Handbook").id), "databaseBlock").map((node) => node.attrs!.pageid)).toEqual([named("People").id]);
    expect(nodes(await read(named("Guide to a very long name").id), "databaseBlock").map((node) => node.attrs!.pageid)).toEqual([named("Tasks").id]);
    const { rows, properties } = await ada.api.databases.get.query({ id: named("People").id });
    expect(rows.map((row) => row.title)).toEqual(["Kim", "Avery"]);
    expect(rows[0]!.properties[properties[0]!.id]).toBe("kim@example.com");
  });
});

describe("choices", () => {
  test("private pages can be opened or left out", async () => {
    const open = await bring(pack(EXPORT), { private: "workspace" });
    expect(open.result.top.map((entry) => entry.private)).toEqual([false, false]);
    const without = await bring(pack(EXPORT), { private: "skip" });
    expect(without.result.top.map((entry) => entry.title)).toEqual(["Handbook"]);
    expect(without.tree.map((entry) => entry.title)).not.toContain("Diary");
    expect(without.notes).toContain("2 private pages were left out");
  });

  test("when everything was private, it does not get a folder of its own, and stays private", async () => {
    const { result } = await bring(pack({ [`Private & Shared/Diary ${id(5)}.html`]: page(5, "Diary", "<p>x</p>"), [`Private & Shared/Notes ${id(7)}.html`]: page(7, "Notes", "") }));
    expect(result.top.map((entry) => [entry.title, entry.private])).toEqual([["Diary", true], ["Notes", true]]);
  });

  test("a link to a page that was left out does not bring it along as a file", async () => {
    const { tree, notes, result } = await bring(pack({ [`Open ${id(1)}.html`]: page(1, "Open", `<p>${link("Private & Shared/Secret.html", "Look here")}</p>`), "Private & Shared/Secret.html": page(2, "Secret", "<p>psst</p>") }), { private: "skip" });
    expect(tree.map((entry) => entry.title)).toEqual(["Open"]);
    expect(result.files).toBe(0);
    expect(notes).toContain("1 private page was left out");
  });

  test("teamspaces become pages that list what is in them", async () => {
    const { result, tree } = await bring(pack({ [`Design/Colors ${id(1)}.html`]: page(1, "Colors", ""), [`Sales/Offers ${id(2)}.html`]: page(2, "Offers", "") }));
    expect(result.top.map((entry) => [entry.title, entry.pages])).toEqual([["Design", 1], ["Sales", 1]]);
    expect(nodes(await read(result.top[0]!.id), "subpage")[0]!.attrs!.pageid).toBe(tree.find((entry) => entry.title === "Colors")!.id);
  });

  test("only administrators can import", async () => {
    expect((await send(bob, pack(EXPORT))).statusCode).toBe(403);
  });
});

describe("databases that do not fit", () => {
  const rows = (...cells: string[][]) => cells.map((row, index) => [link(`Things ${id(50)}/Row ${index} ${id(51 + index)}.html`, `Row ${index}`), ...row]);
  const files = (head: [string, string][], ...cells: string[][]) => ({
    [`Things ${id(50)}.html`]: page(50, "Things", table([["Title", "Name"], ...head], rows(...cells))),
    ...Object.fromEntries(cells.map((_, index) => [`Things ${id(50)}/Row ${index} ${id(51 + index)}.html`, page(51 + index, `Row ${index}`, "")])),
  });

  test("a single odd value turns the column into text, and nothing gets lost", async () => {
    const { result, notes } = await bring(pack(files([["Number", "Count"], ["Date", "When"], ["Checkbox", "Yes"], ["Relation", "Other"]], ["12", time("Next moon"), box(true), link(`Gone ${id(90)}/Lost ${id(91)}.html`, "Lost")], ["a dozen", time("March 1, 2026"), box(false), ""])));
    const { properties, rows: found } = await ada.api.databases.get.query({ id: result.top[0]!.id });
    expect(properties.map((property) => property.type)).toEqual(["text", "text", "checkbox", "text"]);
    expect(properties.map((property) => found[0]!.properties[property.id])).toEqual(["12", "Next moon", true, "Lost"]);
    expect(found[1]!.properties[properties[0]!.id]).toBe("a dozen");
    expect(notes).toContain("Count in Things, When in Things, Other in Things");
  });

  test("rows without a page, and a row that shows its own database", async () => {
    const zip = pack({
      [`Home ${id(1)}.html`]: page(1, "Home", inline("Loose", table([["Title", "Name"], ["Select", "Kind"]], [["Alone", tag("A")], ["", ""]]))),
      [`Home ${id(1)}/Log ${id(2)}/Entry ${id(3)}.html`]: page(3, "Entry", inline("Log", table([["Title", "Name"]], [[link(`../Log ${id(2)}/Entry ${id(3)}.html`, "Entry")]]))),
    });
    const { tree } = await bring(zip);
    const at = (title: string) => tree.find((entry) => entry.title === title)!;
    expect(at("Loose").parentId).toBe(at("Home").id);
    const { rows: loose } = await ada.api.databases.get.query({ id: at("Loose").id });
    expect(loose.map((row) => row.title)).toEqual(["Alone"]);
    expect(at("Log").parentId).toBe(at("Home").id);
    const { rows: log } = await ada.api.databases.get.query({ id: at("Log").id });
    expect(log.map((row) => row.title)).toEqual(["Entry"]);
  });

  test("the groups of a status follow its names before its colors", async () => {
    const { result } = await bring(pack(files([["Status", "Estado"]], [status("Finalizado", "brown")], [status("Falta entregar", "green")], [status("No empezado", "red")])));
    const { properties } = await ada.api.databases.get.query({ id: result.top[0]!.id });
    expect(properties[0]!.config.options!.map(({ name, group }) => [name, group])).toEqual([["No empezado", "todo"], ["Falta entregar", "active"], ["Finalizado", "done"]]);
  });

  test("a row exported on its own keeps its properties as text", async () => {
    const { result } = await bring(pack({ [`Call ${id(1)}.html`]: page(1, "Call", "<p>Twice.</p>", { properties: [["status", "State", status("Done", "green")], ["person", "Who", user("Bob")]] }) }));
    expect(toMarkdown(await read(result.top[0]!.id))).toMatch(/\*\*State: \*\*Done|\*\*State:\*\* Done/);
  });
});

test("links as older exports write them", async () => {
  const sheet = "https://docs.google.com/spreadsheets/d/abc/edit";
  const { result } = await bring(pack({
    [`Old ${id(1)}.html`]: page(1, "Old",
      '<figure id="1"><div class="source">https://example.com/plain</div></figure>' +
      `<figure id="2"><div class="bookmark source"><img style="width:1em" src="https://example.com/type.png"/><a href="${sheet}">Our budget</a><br/><a class="bookmark-href" href="${sheet}">${sheet}</a></div></figure>`),
  }));
  const doc = await read(result.top[0]!.id);
  expect(nodes(doc, "text").map((node) => [node.text, node.marks?.[0]?.attrs?.href])).toEqual([["https://example.com/plain", "https://example.com/plain"], ["Our budget", sheet]]);
  expect(nodes(doc, "imageBlock")).toHaveLength(0);
});

describe("other files", () => {
  const message = async (zip: Uint8Array) => {
    const response = await send(ada, zip);
    expect(response.statusCode).toBe(400);
    return (response.json() as { message: string }).message;
  };
  test("say what to do instead", async () => {
    expect(await message(strToU8("nothing"))).toContain("not a zip file");
    expect(await message(pack({ [`Page ${id(1)}.md`]: strToU8("# Page") }))).toContain("choose HTML");
    expect(await message(inParts({ [`Page ${id(1)}.csv`]: strToU8("a,b") }))).toContain("Markdown and CSV");
    expect(await message(pack({ "page.pdf": strToU8("%PDF") }))).toContain("PDF");
    expect(await message(pack({ "metadata.json": strToU8("{}"), "uploads/plan.pdf": strToU8("%PDF") }))).toContain("no pages from Notion");
    expect(await message(pack({ "photo.jpg": strToU8("x") }))).toContain("no pages from Notion");
    expect(await message(pack({ "index.html": strToU8("<p>My site</p>") }))).toContain("no pages from Notion");
    expect((await ada.request("POST", "/import/other", {})).statusCode).toBe(404);
  });

  test("several parts are put together", async () => {
    const [first, ...others] = Object.entries(EXPORT).filter(([name]) => name !== "index.html");
    const { result } = await bring(inParts(Object.fromEntries([first!]), Object.fromEntries(others)));
    expect(result.pages).toBe(12);
  });

  test("nothing is added when a file cannot be stored", async () => {
    const before = (await ada.api.pages.tree.query()).length;
    const original = s.app.storage.write;
    s.app.storage.write = () => Promise.reject(new Error("full"));
    try {
      expect((await send(ada, pack(EXPORT))).statusCode).toBe(202);
      expect((await finish()).state).toBe("failed");
    } finally {
      s.app.storage.write = original;
    }
    expect((await ada.api.pages.tree.query()).length).toBe(before);
  });
});

test("dates in words and numbers", () => {
  const ctx = { zone: "America/New_York", exported: new Date(2026, 4, 10), dayFirst: true };
  const start = (text: string) => readDate(text, ctx)?.start ?? null;
  expect(["March 1, 2026", "Mar 1, 2026", "1 March 2026", "1 mars 2026", "1. März 2026", "1 de marzo de 2026", "2026/03/01", "01/03/2026", "2026年3月1日"].map(start)).toEqual(Array(9).fill("2026-03-01"));
  expect(["Today", "yesterday"].map(start)).toEqual(["2026-05-10", "2026-05-09"]);
  expect(start("March 1, 2026 10:00 AM (GMT+2)")).toBe("2026-03-01T08:00:00.000Z");
  expect(start("March 1, 2026 12:30 AM")).toBe("2026-03-01T05:30:00.000Z");
  expect(start("July 1, 2026 15:00")).toBe("2026-07-01T19:00:00.000Z");
  expect(readDate("March 1, 2026 → March 3, 2026", ctx)).toEqual({ start: "2026-03-01", end: "2026-03-03" });
  expect(["February 30, 2026", "Soon", "", "March 2026", "March 1, 2026 25:00"].map(start)).toEqual([null, null, null, null, null]);
  expect([daysComeFirst(["25/12/2026"]), daysComeFirst(["12/25/2026"]), daysComeFirst(["01/02/2026"])]).toEqual([true, false, null]);
});
