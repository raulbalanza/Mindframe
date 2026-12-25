import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { strFromU8, unzipSync } from "fflate";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { files } from "../server/db/index.ts";
import { schema } from "../server/docs.ts";
import { zipStream } from "../server/lib/zip.ts";
import { CALCULATIONS, FILTER_OPERATORS, NUMBER_FORMATS, PROPERTY_TYPES, RELATIVE_RANGES, VIEW_TYPES } from "../shared/database.ts";
import type { JsonNode } from "../shared/editor/json.ts";
import { startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Awaited<ReturnType<TestServer["join"]>>;
let ada: TestServer["admin"];
let bob: Person;
let adaId: string;
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  bob = await s.join("Bob");
  adaId = (await ada.api.auth.status.query()).user!.id;
});
afterAll(() => s.stop());

const DESCRIPTION = readFileSync("docs/export-format.md", "utf8");
const text = (value: string): JsonNode => ({ type: "text", text: value });
const page = async (title: string, section: "workspace" | "private" = "workspace", who: Pick<Person, "api"> = ada) => (await who.api.pages.create.mutate({ title, section })).id;
const write = (id: string, content: JsonNode[]) => s.app.docs.replace(id, { id: adaId, role: "admin" }, { type: "doc", content });
const upload = async (name: string, content: string, pageId: string) =>
  (
    (await ada.request("POST", `/files?pageId=${pageId}`, {
      headers: { "content-type": "multipart/form-data; boundary=XX" },
      body: `--XX\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--XX--\r\n`,
    })).json() as { id: string }
  ).id;

/** The export, read the way other software would. */
async function open(query = "") {
  const response = await ada.request("GET", `/export/workspace${query}`);
  expect(response.statusCode).toBe(200);
  const zip = unzipSync(new Uint8Array(response.rawPayload));
  const read = (name: string) => strFromU8(zip[name]!);
  const manifest = JSON.parse(read("mindframe.json"));
  return {
    manifest,
    read,
    names: Object.keys(zip),
    page: (id: string) => JSON.parse(read(`pages/${id}.json`)),
    ids: (manifest.pages as { id: string }[]).map((entry) => entry.id),
    /** Everything in it, to look for what should not be there. */
    everything: Object.values(zip).map((bytes) => strFromU8(bytes)).join("\n"),
  };
}

test("other software can read everything from the zip", async () => {
  const guide = await page("Guide");
  const second = (await ada.api.pages.create.mutate({ title: "Second", parentId: guide })).id;
  const first = (await ada.api.pages.create.mutate({ title: "First, once", parentId: guide })).id;
  await ada.api.pages.move.mutate({ id: first, parentId: guide, afterId: null });
  const file = await upload("a plan?.txt", "the plan", guide);
  const [person, table] = (await ada.api.pages.import.mutate({ files: [{ name: "x.md", content: "x" }, { name: "Stock.csv", content: "Name,Amount\nFlour,3\nSalt,1\n" }] })).ids as [string, string];
  await ada.api.pages.move.mutate({ id: table, parentId: guide });
  await write(guide, [
    { type: "heading", attrs: { level: 2 }, content: [text("Start")] },
    { type: "paragraph", content: [{ type: "text", text: "red", marks: [{ type: "ink", attrs: { color: "rose" } }] }, { type: "mention", attrs: { kind: "page", target: first, label: "First, once" } }, { type: "mention", attrs: { kind: "user", target: bob.id, label: "Bob", key: "k" } }] },
    { type: "fileBlock", attrs: { fileid: file, name: "a plan?.txt", size: 8, mime: "text/plain" } },
    { type: "databaseBlock", attrs: { pageid: table } },
  ]);
  await ada.api.pages.update.mutate({ id: first, title: "First" });
  await ada.api.sharing.setAccess.mutate({ id: second, access: "workspace", workspaceLevel: "comment" });
  await ada.api.sharing.grant.mutate({ id: guide, userIds: [bob.id], level: "edit" });
  const comment = await bob.api.comments.create.mutate({ pageId: guide, body: "Which one?", quote: "red" });
  await ada.api.comments.create.mutate({ pageId: guide, threadId: comment.id, body: "All" });
  await ada.api.pages.archive.mutate({ id: person });

  const { manifest, page: get, read, names, ids } = await open("?private=1");
  expect(manifest).toMatchObject({ format: "mindframe-export", version: 1, url: "http://mindframe.test", workspace: { name: "Test" } });
  expect(names.at(-1)).toBe("mindframe.json");
  expect(manifest.people).toContainEqual({ id: bob.id, name: "Bob", email: "bob@example.com", role: "member", active: true });
  expect(read("FORMAT.md")).toBe(DESCRIPTION);

  // Parents first, siblings in order.
  const inside = (manifest.pages as { id: string; parentId: string | null }[]).filter((entry) => entry.parentId === guide).map((entry) => entry.id);
  expect(inside).toEqual([first, second, table]);
  for (const entry of manifest.pages) if (entry.parentId) expect(ids.indexOf(entry.parentId)).toBeLessThan(ids.indexOf(entry.id));
  expect(ids.map((id) => names.includes(`pages/${id}.json`))).not.toContain(false);

  const exported = get(guide);
  expect(exported).toMatchObject({ kind: "page", title: "Guide", parentId: null, sectionId: manifest.sections[0].id, access: { mode: "workspace", level: "full", ownerId: adaId }, sharedWith: [{ personId: bob.id, level: "edit" }], archivedAt: null, createdBy: adaId });
  expect(exported.body.content[1].content[0]).toEqual({ type: "text", text: "red", marks: [{ type: "ink", attrs: { color: "rose" } }] });
  // By the name it has now.
  expect(exported.body.content[1].content[1].attrs).toMatchObject({ kind: "page", target: first, label: "First" });
  expect(exported.comments).toMatchObject([{ id: comment.id, threadId: null, authorId: bob.id, body: "Which one?", quote: "red" }, { threadId: comment.id, authorId: adaId, body: "All", quote: null }]);
  expect(get(first).access).toBeNull();
  expect(get(second).access).toMatchObject({ mode: "workspace", level: "comment" });
  expect(get(person).archivedAt).toBeTruthy();

  // The links in the Markdown lead to other files in the zip.
  const markdown = read(`pages/${guide}.md`);
  expect(markdown).toContain("## Start\n");
  const links = [...markdown.matchAll(/\]\(([^)]+)\)/g)].map((match) => path.posix.join("pages", decodeURIComponent(match[1]!)));
  expect(links).toEqual([`pages/${first}.md`, `files/${file}/a plan .txt`, `pages/${table}.json`]);
  for (const link of links) expect(names).toContain(link);
  expect(manifest.files).toContainEqual(expect.objectContaining({ id: file, pageId: guide, name: "a plan?.txt", mime: "text/plain", size: 8, path: links[1] }));
  expect(read(links[1]!)).toBe("the plan");

  const database = get(table);
  expect([database.kind, database.body, names.includes(`pages/${table}.md`)]).toEqual(["database", null, false]);
  const [amount] = database.database.properties;
  expect(amount).toMatchObject({ name: "Amount", type: "number" });
  expect(database.database.views[0].type).toBe("table");
  const rows = (manifest.pages as { id: string; parentId: string }[]).filter((entry) => entry.parentId === table).map((entry) => get(entry.id));
  expect(rows.map((row) => [row.title, row.properties])).toEqual([["Flour", { [amount.id]: 3 }], ["Salt", { [amount.id]: 1 }]]);
});

test("only administrators can export the workspace", async () => {
  const gil = await s.join("Gil", "guest");
  for (const person of [bob, gil]) expect((await person.request("GET", "/export/workspace?private=1")).statusCode).toBe(403);
  const stranger = await s.browser().request("GET", "/export/workspace");
  expect([stranger.statusCode, stranger.headers.location]).toEqual([302, "/login"]);
});

test("nothing private gets out unless it was asked for, and never what belongs to others", async () => {
  const mine = await page("Diary of Ada", "private");
  const shared = await page("Lent by Bob", "private", bob);
  const his = await page("Diary of Bob", "private", bob);
  await bob.api.sharing.grant.mutate({ id: shared, userIds: [adaId], level: "view" });
  await bob.api.comments.create.mutate({ pageId: his, body: "Bobs thought" });
  // Open to everybody, inside a page that is not.
  const open1 = (await bob.api.pages.create.mutate({ title: "Open drawer", parentId: his })).id;
  await bob.api.sharing.setAccess.mutate({ id: open1, access: "workspace" });
  const thrown = await page("Thrown away");
  await ada.api.pages.trash.mutate({ id: thrown });
  const linking = await page("Linking");
  await write(linking, [{ type: "paragraph", content: [text("See "), { type: "mention", attrs: { kind: "page", target: his, label: "Diary of Bob" } }, text(" and "), { type: "mention", attrs: { kind: "page", target: mine, label: "Diary of Ada" } }] }]);

  const without = await open();
  expect([mine, shared, his, thrown].filter((id) => without.ids.includes(id))).toEqual([]);
  for (const secret of ["Diary of Ada", "Lent by Bob", "Diary of Bob", "Bobs thought", "Thrown away"]) expect(without.everything).not.toContain(secret);
  expect(without.page(open1)).toMatchObject({ parentId: null, access: { mode: "workspace" }, sectionId: without.manifest.sections[0].id });
  expect(without.read(`pages/${linking}.md`)).toBe("See Private page and Private page\n");

  const all = await open("?private=1");
  expect([mine, shared, his, thrown].filter((id) => all.ids.includes(id))).toEqual([mine, shared]);
  expect(all.page(mine)).toMatchObject({ sectionId: null, access: { mode: "private", level: null, ownerId: adaId } });
  for (const secret of ["Diary of Bob", "Bobs thought", "Thrown away"]) expect(all.everything).not.toContain(secret);
  expect(all.everything).not.toMatch(/passwordHash|tokenHash|storageKey/);
});

test("a file that was lost does not stop the export", async () => {
  const id = await page("Lost and found");
  const [lost, kept] = [await upload("lost.txt", "gone", id), await upload("kept.txt", "here", id)];
  const [row] = await s.app.db.select().from(files).where(eq(files.id, lost));
  await s.app.storage.remove(row!.storageKey);
  const { manifest, read } = await open();
  const pathOf = (file: string) => manifest.files.find((entry: { id: string }) => entry.id === file).path;
  expect(pathOf(lost)).toBeNull();
  expect(read(pathOf(kept))).toBe("here");
});

test("a download that is cancelled stops the work behind it", async () => {
  const file = new Readable({ read() { this.push(Buffer.alloc(1000)); } });
  let made = 0;
  const entries = async function* () {
    for (;;) yield { path: `${++made}`, content: made === 3 ? file : "text" };
  };
  const zip = zipStream(entries());
  for await (const _ of zip) if (made === 3) break;
  await vi.waitFor(() => expect(file.destroyed).toBe(true));
  expect(made).toBe(3);
});

test("the description of the format names everything that can be in an export", async () => {
  const names = [...Object.keys(schema.nodes), ...Object.keys(schema.marks), ...PROPERTY_TYPES, ...VIEW_TYPES, ...FILTER_OPERATORS, ...CALCULATIONS, ...NUMBER_FORMATS, ...RELATIVE_RANGES];
  const attributes = Object.values(schema.nodes).flatMap((type) => Object.keys(type.spec.attrs ?? {})).filter((name) => name !== "type");
  const { manifest, page: get, ids } = await open("?private=1");
  const fields = [...Object.keys(manifest), ...ids.flatMap((id) => Object.keys(get(id))), ...Object.keys(manifest.files[0]), ...Object.keys(manifest.people[0])];
  const missing = [...new Set([...names, ...attributes, ...fields])].filter((name) => !DESCRIPTION.includes(`\`${name}\``) && !DESCRIPTION.includes(`"${name}"`));
  expect(missing).toEqual([]);
});
