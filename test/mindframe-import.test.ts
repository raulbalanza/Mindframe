import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { users } from "../server/db/index.ts";
import { walk, type JsonNode } from "../shared/editor/json.ts";
import { startServer, type TestServer } from "./harness.ts";

type Person = Pick<Awaited<ReturnType<TestServer["join"]>>, "api" | "request">;
type Json = Record<string, any>;
let old: TestServer;
let s: TestServer;
let bob: Person & { id: string };
beforeAll(async () => {
  [old, s] = await Promise.all([startServer(), startServer()]);
  await Promise.all([old.setup(), s.setup()]);
  bob = await s.join("Bob");
});
afterAll(() => Promise.all([old.stop(), s.stop()]));

const text = (value: string): JsonNode => ({ type: "text", text: value });
const line = (...content: JsonNode[]): JsonNode => ({ type: "paragraph", content });
const form = (name: string, content: Uint8Array) => ({
  headers: { "content-type": "multipart/form-data; boundary=XX" },
  body: Buffer.concat([Buffer.from(`--XX\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`), content, Buffer.from("\r\n--XX--\r\n")]),
});
const exported = async (from: TestServer, query = "?private=1") => new Uint8Array((await from.admin.request("GET", `/export/workspace${query}`)).rawPayload);
const send = (zip: Uint8Array, choices: Record<string, string> = {}, who: Person = s.admin) => who.request("POST", `/import/mindframe?${new URLSearchParams(choices)}`, form("export.zip", zip));
const bring = async (zip: Uint8Array, choices: Record<string, string> = { section: "same" }) => {
  const response = await send(zip, choices);
  expect([response.statusCode, response.body]).toEqual([202, "{}"]);
  for (;;) {
    const status = await s.admin.api.imports.status.query();
    if (status.state === "done") return status.result;
    if (status.state !== "running") throw new Error(JSON.stringify(status));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const refused = async (zip: Uint8Array) => {
  const response = await send(zip);
  expect(response.statusCode).toBe(400);
  return (response.json() as { message: string }).message;
};
const open = (zip: Uint8Array) => {
  const files = unzipSync(zip);
  const read = (name: string): Json => JSON.parse(strFromU8(files[name]!));
  const manifest = read("mindframe.json");
  return { manifest, files, pages: (manifest.pages as Json[]).map((page): Json => read(`pages/${page.id}.json`)) };
};

const ADA = "a0000000-0000-4000-8000-000000000001";
const BOB = "a0000000-0000-4000-8000-000000000002";
const CLEO = "a0000000-0000-4000-8000-000000000003";
/** An export written by hand. Pages get the fields that matter to the test. */
const made = (pages: (Json & { id: string })[], more: Json = {}, extra: Record<string, Uint8Array> = {}) =>
  zipSync({
    "mindframe.json": strToU8(JSON.stringify({
      format: "mindframe-export", version: 1, url: "https://old.example.com",
      people: [{ id: ADA, name: "Ada", email: "Ada@example.com" }, { id: BOB, name: "Bob", email: "bob@example.com" }, { id: CLEO, name: "Cleo", email: "cleo@example.com" }],
      pages: pages.map(({ id, parentId = null }) => ({ id, parentId })), ...more,
    })),
    ...Object.fromEntries(pages.map((page) => [`pages/${page.id}.json`, strToU8(JSON.stringify({ kind: "page", title: page.id, body: { type: "doc", content: [line(text("Text"))] }, access: page.parentId ? null : { mode: "workspace", level: "full", ownerId: ADA }, ...page }))])),
    ...extra,
  });
const find = async (who: Person, title: string) => (await who.api.pages.tree.query()).find((page) => page.title === title);

test("a workspace comes out of the second one as it went into the first", async () => {
  const { api } = old.admin;
  const adaId = (await api.auth.status.query()).user!.id;
  const oldBob = await old.join("Bob");
  const { id: team } = await api.sections.create.mutate({ name: "Team" });
  const page = async (title: string, options: Json = {}) => (await api.pages.create.mutate({ title, section: "workspace", ...options })).id;
  const guide = await page("Guide", { section: team });
  const child = await page("Child", { parentId: guide });
  const [stock] = (await api.pages.import.mutate({ files: [{ name: "Stock.csv", content: "Name,Amount,Due\nFlour,3,2026-01-02\nSalt,1,\n" }] })).ids as [string];
  await api.pages.move.mutate({ id: stock, parentId: guide });
  const { properties: [amount, due], rows, views } = await api.databases.get.query({ id: stock });
  const { id: who } = await api.databases.addProperty.mutate({ databaseId: stock, name: "Who", type: "person" });
  const { id: next } = await api.databases.addProperty.mutate({ databaseId: stock, name: "Next", type: "relation", config: { databaseId: stock } });
  await api.databases.setValue.mutate({ rowId: rows[0]!.id, propertyId: who, value: [oldBob.id] });
  await api.databases.setValue.mutate({ rowId: rows[0]!.id, propertyId: next, value: [rows[1]!.id] });
  await api.databases.updateView.mutate({
    id: views[0]!.id, name: "All",
    config: { match: "any", filters: [{ propertyId: who, operator: "contains", value: oldBob.id }, { propertyId: next, operator: "contains", value: rows[1]!.id }, { propertyId: "title", operator: "contains", value: "a" }], sorts: [{ propertyId: amount!.id, direction: "desc" }], hidden: [due!.id], widths: { [amount!.id]: 120 }, calculations: { [amount!.id]: "sum" }, dateBy: due!.id },
  });
  await api.databases.addView.mutate({ databaseId: stock, name: "Days", type: "calendar" });

  const file = (await old.admin.request("POST", `/files?pageId=${guide}`, form("plan.txt", Buffer.from("the plan")))).json() as { id: string };
  const cover = (await old.admin.request("POST", `/files?pageId=${child}`, form("cover.txt", Buffer.from("the cover")))).json() as { id: string };
  await old.app.docs.replace(guide, { id: adaId, role: "admin" }, { type: "doc", content: [
    { type: "callout", attrs: { emoji: "🌲", color: "moss" }, content: [line({ type: "text", text: "red", marks: [{ type: "ink", attrs: { color: "rose" } }] })] },
    line({ type: "mention", attrs: { kind: "page", target: child, label: "Child" } }, { type: "mention", attrs: { kind: "user", target: oldBob.id, label: "Bob" } }, { type: "mention", attrs: { kind: "date", target: "2026-01-02", label: "2026-01-02" } }),
    line({ type: "text", text: "link", marks: [{ type: "link", attrs: { href: `http://mindframe.test/p/${child}#top` } }] }),
    { type: "fileBlock", attrs: { fileid: file.id, name: "plan.txt", size: 8, mime: "text/plain" } },
    { type: "databaseBlock", attrs: { pageid: stock } },
  ] });
  await api.pages.update.mutate({ id: child, icon: "🌱", cover: `file:${cover.id}`, fullWidth: true, smallText: true });
  await api.pages.update.mutate({ id: child, locked: true });
  await api.sharing.setAccess.mutate({ id: child, access: "private" });
  await api.sharing.grant.mutate({ id: child, userIds: [oldBob.id], level: "comment" });
  const { id: thread } = await oldBob.api.comments.create.mutate({ pageId: guide, body: `Ask @[Ada](${adaId})`, quote: "red" });
  await api.comments.create.mutate({ pageId: guide, threadId: thread, body: "Done" });
  await api.comments.resolve.mutate({ id: thread, resolved: true });
  await api.pages.saveAsTemplate.mutate({ id: guide });
  const index = await page("Everything");
  await page("Inside the index", { parentId: index });
  await api.pages.setIndex.mutate({ id: index, isIndex: true });
  const above = await page("Old things");
  const below = await page("Older things", { parentId: above });
  await api.pages.archive.mutate({ id: below });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await api.pages.archive.mutate({ id: above });
  // Private, and lent to the administrator who exports.
  const { id: lent } = await oldBob.api.pages.create.mutate({ title: "Lent by Bob", section: "private" });
  await oldBob.api.sharing.grant.mutate({ id: lent, userIds: [adaId], level: "view" });

  // Out of the way, because a new workspace has some pages already.
  for (const { id, parentId } of await s.admin.api.pages.tree.query()) if (!parentId) await s.admin.api.pages.trash.mutate({ id });
  for (const { id } of await s.admin.api.pages.templates.query()) await s.admin.api.pages.trash.mutate({ id });
  const before = await exported(old);
  const result = await bring(before);
  expect(result.notes).toEqual([]);
  const after = await exported(s);

  /** Without what has to be different: ids by the order in which they appear, and when files were stored. */
  const comparable = (zip: Uint8Array) => {
    const { manifest, pages, files } = open(zip);
    const contents = manifest.files.map((entry: Json) => [entry.name, entry.mime, entry.size, pages.find((page) => page.id === entry.pageId)!.title, strFromU8(files[entry.path]!)]).sort();
    // A page nobody wrote in gets an id for its empty line.
    for (const page of pages) if (page.body?.content.length === 1) delete page.body.content[0].attrs;
    const people = manifest.people.map((entry: Json) => [entry.email, entry.id]).sort();
    const ids = new Map<string, string>();
    return JSON.parse(JSON.stringify({ sections: manifest.sections, people, pages, contents }).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
      if (!ids.has(id)) ids.set(id, `id ${ids.size}`);
      return ids.get(id)!;
    }));
  };
  expect(comparable(after)).toEqual(comparable(before));
  expect(open(after).pages.length).toBe(result.pages);

  // The archive restores what was archived together.
  const archived = open(after).pages.filter((entry) => entry.archivedAt);
  await s.admin.api.pages.unarchive.mutate({ id: archived.find((entry) => entry.title === "Old things")!.id });
  expect(await find(s.admin, "Old things")).toBeTruthy();
  expect(await find(s.admin, "Older things")).toBeUndefined();
  // Rows, search and backlinks work like in any other page.
  const copy = (await find(s.admin, "Child"))!;
  expect((await s.admin.api.pages.get.query({ id: copy.id })).backlinks.map((link) => link.title)).toContain("Guide");
});

describe("access", () => {
  const PAGES = [
    { id: "Open" },
    { id: "Hidden part", parentId: "Open", access: { mode: "private", level: null, ownerId: BOB } },
    { id: "Below it", parentId: "Hidden part" },
    { id: "Bobs diary", access: { mode: "private", level: null, ownerId: BOB }, sharedWith: [{ personId: CLEO, level: "view" }] },
    { id: "Cleos diary", access: { mode: "private", level: null, ownerId: CLEO } },
    { id: "Nobody knows", access: null },
    { id: "Pointing", body: { type: "doc", content: [line(text("to "), { type: "mention", attrs: { kind: "page", target: "Bobs diary", label: "Bobs diary" } }), { type: "subpage", attrs: { pageid: "Bobs diary" } }] } },
  ];
  const bodyOf = async (title: string) => s.app.docs.read((await find(s.admin, title))!.id);
  const clear = async () => {
    for (const who of [s.admin, bob]) for (const { id, parentId } of await who.api.pages.tree.query()) if (!parentId) await who.api.pages.trash.mutate({ id }).catch(() => {});
  };

  test("private pages go back to their owners, or to the person who imports", async () => {
    await clear();
    const { top, notes } = await bring(made(PAGES), { section: "workspace" });
    expect(top.map((page) => [page.title, page.private])).toEqual([["Open", false], ["Cleos diary", true], ["Nobody knows", true], ["Pointing", false]]);
    expect(notes.find((note) => note.includes("went back"))).toContain("Bobs diary");
    expect(notes.find((note) => note.includes("no account here"))).toContain("Cleo");
    const titles = async (who: Person) => (await who.api.pages.tree.query()).map((page) => page.title).filter((title) => PAGES.some((page) => page.id === title)).sort();
    expect(await titles(bob)).toEqual(["Below it", "Bobs diary", "Hidden part", "Open", "Pointing"]);
    expect(await titles(s.admin)).toEqual(["Cleos diary", "Nobody knows", "Open", "Pointing"]);
  });

  test("or are left out, and nothing says what they were called", async () => {
    await clear();
    const { pages, notes } = await bring(made(PAGES), { section: "workspace", private: "skip" });
    expect(pages).toBe(2);
    expect(notes.join()).toContain("5 private pages were left out");
    expect(JSON.stringify(await bodyOf("Pointing"))).not.toContain("Bobs diary");
    expect(JSON.stringify(await bodyOf("Pointing"))).toContain("Private page");
  });

  test("or are open to the workspace", async () => {
    await clear();
    const dora = await s.join("Dora");
    const { top } = await bring(made(PAGES), { section: "workspace", private: "workspace" });
    expect(top.some((page) => page.private)).toBe(false);
    for (const { id } of PAGES) expect(await find(dora, id), id).toBeTruthy();
    expect((await find(dora, "Bobs diary"))!.level).toBe("edit");
  });

  test("in the private section, everything is for the person who imports", async () => {
    await clear();
    await bring(made(PAGES), { section: "private", private: "private" });
    for (const { id } of PAGES) {
      expect(await find(s.admin, id), id).toBeTruthy();
      expect(await find(bob, id), id).toBeUndefined();
    }
  });

  test("nobody gets a page by signing up with the address of somebody else", async () => {
    await clear();
    const eve = await s.join("Eve");
    await s.app.db.update(users).set({ email: "cleo@example.com", emailVerified: false }).where(eq(users.id, eve.id));
    const { notes } = await bring(made(PAGES), { section: "workspace" });
    expect(await find(eve, "Cleos diary")).toBeUndefined();
    expect(await find(eve, "Bobs diary")).toBeUndefined();
    expect(await find(s.admin, "Cleos diary")).toBeTruthy();
    expect(notes.find((note) => note.includes("never confirmed"))).toContain("Cleo");
    await s.app.db.update(users).set({ email: "eve@example.com" }).where(eq(users.id, eve.id));
  });

  test("only administrators import", async () => {
    expect((await send(made(PAGES), {}, bob)).statusCode).toBe(403);
  });
});

test("what cannot be kept is left out, and said", async () => {
  const zip = made([
    { id: "Odd things", title: "Odd things", cover: "url(javascript:alert(1))", icon: "<script>", body: { type: "doc", content: [
      line(text("a "), { type: "mention", attrs: { kind: "user", target: CLEO, label: "Cleo" } }),
      { type: "imageBlock", attrs: { fileid: "f1", caption: "The harbor" } },
      line({ type: "text", text: "there", marks: [{ type: "link", attrs: { href: "https://old.example.com/p/Base" } }] }),
    ] }, comments: [{ id: "c2", threadId: "gone", authorId: CLEO, body: `Hi @[Cleo](${CLEO})` }] },
    { id: "From tomorrow", title: "From tomorrow", body: { type: "doc", content: [{ type: "hologram", content: [text("Still readable")] }, line(text("And this"))] } },
    { id: "Base", title: "Base", kind: "database", body: null, database: { properties: [{ id: "p1", name: "Size", type: "number" }, { id: "p2", name: "Smell", type: "smell" }], views: [{ name: "Cube", type: "cube" }] } },
    { id: "Row", title: "Row", parentId: "Base", properties: { p1: "large", p2: 1 } },
  ], { files: [{ id: "f1", pageId: "Odd things", name: "harbor.png", mime: "image/png", path: "files/f1/harbor.png" }] });
  const { notes } = await bring(zip);
  const page = async (title: string) => s.admin.api.pages.get.query({ id: (await find(s.admin, title))!.id });
  const odd = await page("Odd things");
  expect([odd.icon, odd.cover]).toEqual([null, null]);
  const base = await page("Base");
  const body = await s.app.docs.read(odd.id);
  const links: unknown[] = [];
  walk(body, (node) => node.marks?.forEach((mark) => links.push(mark.attrs?.href)));
  expect(links).toEqual([`http://mindframe.test/p/${base.id}`]);
  expect(JSON.stringify(body)).toContain("@Cleo");
  expect(JSON.stringify(body)).toContain("The harbor");
  expect((await s.admin.api.comments.list.query({ pageId: odd.id })).map((comment) => comment.body)).toEqual(["Hi @Cleo"]);
  const later = JSON.stringify(await s.app.docs.read((await page("From tomorrow")).id));
  expect(later).toContain("And this");
  const database = await s.admin.api.databases.get.query({ id: base.id });
  expect([database.properties.map((entry) => entry.name), database.views.map((view) => view.type), database.rows[0]!.properties]).toEqual([["Size"], ["table"], {}]);
  const all = notes.join("\n");
  for (const part of ["harbor.png", "Smell", "Size", "From tomorrow"]) expect(all).toContain(part);
});

test("other files are refused with an explanation", async () => {
  expect(await refused(strToU8("nothing"))).toContain("not a zip file");
  expect(await refused(zipSync({ "Guide.md": strToU8("# Guide") }))).toContain("not the export of a workspace");
  expect(await refused(zipSync({ "FORMAT.md": strToU8("x") }))).toContain("not complete");
  expect(await refused(made([], { version: 2 }))).toContain("newer version");
  expect(await refused(made([], { format: "other" }))).toContain("not the export");
  expect(await refused(made([], { pages: [{ id: "Lost" }] }))).toContain("missing");
  expect(await refused(made([{ id: "A", parentId: "B" }, { id: "B", parentId: "A" }]))).toContain("no clear order");
  // Repacked, everything is in a folder.
  const inFolder = zipSync(Object.fromEntries(Object.entries(unzipSync(made([{ id: "In a folder" }]))).map(([name, content]) => [`export/${name}`, content])));
  expect((await bring(inFolder)).pages).toBe(1);
});
