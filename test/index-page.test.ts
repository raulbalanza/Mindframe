import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, expect, test } from "vitest";
import { fromMarkdown } from "../shared/editor/markdown.ts";
import { startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Pick<Awaited<ReturnType<TestServer["join"]>>, "api" | "request">;
let ada: Person;
let bob: Person & { id: string };
let adaId: string;
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  bob = await s.join("Bob");
  adaId = (await ada.api.auth.status.query()).user!.id;
});
afterAll(() => s.stop());

const page = async (title: string, parentId?: string, more: object = {}) =>
  (await ada.api.pages.create.mutate({ title, ...(parentId ? { parentId } : { section: "workspace" as const }), ...more })).id;
const write = (id: string, markdown: string) => s.app.docs.replace(id, { id: adaId, role: "admin" }, fromMarkdown(markdown));
const turn = (id: string, isIndex = true, who = ada) => who.api.pages.setIndex.mutate({ id, isIndex });
const tree = async (id: string, who = ada) => (await who.api.pages.below.query({ id })).map((entry) => entry.title);
const text = async (id: string) => JSON.stringify(await s.app.docs.read(id));

test("the text goes into the history, and the pages inside stay", async () => {
  const id = await page("Handbook");
  const target = await page("Linked");
  const child = await page("Child", id, { addToParent: true });
  await write(id, `Rhubarb rules [see](/p/${target})`);
  await turn(id);
  expect(await ada.api.pages.get.query({ id })).toMatchObject({ isIndex: true, kind: "page" });
  expect(await text(id)).not.toContain("Rhubarb");
  expect(await ada.api.pages.search.query({ query: "Rhubarb" })).toEqual([]);
  expect(await tree(id)).toEqual(["Child"]);

  // A new page inside does not put a block into the empty text.
  await page("Second", id, { addToParent: true });
  expect(await text(id)).not.toContain("subpage");
  expect(await tree(id)).toEqual(["Child", "Second"]);

  const [version] = await ada.api.pages.revisions.query({ id });
  expect(JSON.stringify(await ada.api.pages.revision.query({ id, revisionId: version!.id }))).toContain("Rhubarb");
  await ada.api.pages.restoreRevision.mutate({ id, revisionId: version!.id });
  expect((await ada.api.pages.get.query({ id })).isIndex).toBe(false);
  expect(await text(id)).toContain("Rhubarb");
  expect((await ada.api.pages.get.query({ id: child })).parentId).toBe(id);

  await turn(id);
  await turn(id, false);
  expect((await ada.api.pages.get.query({ id })).isIndex).toBe(false);
  expect(await text(id)).not.toContain("Rhubarb");
});

test("the tree is in order, without rows, the trash, the archive and pages out of reach", async () => {
  const id = await page("Index");
  const [one, two] = [await page("One", id), await page("Two", id)];
  await page("Deep", one);
  const table = await page("Stock", id, { kind: "database" });
  await page("A row", table);
  const [gone, stored, secret] = [await page("Gone", id), await page("Stored", id), await page("Secret", id)];
  await page("Below the secret", secret);
  await turn(id);
  await ada.api.pages.trash.mutate({ id: gone });
  await ada.api.pages.archive.mutate({ id: stored });
  await ada.api.sharing.setAccess.mutate({ id: secret, access: "private" });
  await ada.api.pages.move.mutate({ id: two, parentId: id, afterId: null });
  expect(await tree(id)).toEqual(["Two", "One", "Deep", "Stock", "Secret", "Below the secret"]);
  expect(await tree(id, bob)).toEqual(["Two", "One", "Deep", "Stock"]);

  // A public link opens nothing that is private, and without the pages inside nothing at all.
  const open = async (includeSubpages: boolean) => {
    await ada.api.sharing.setPublic.mutate({ id, enabled: true, includeSubpages });
    const { share } = await ada.api.sharing.get.query({ id });
    const found = await s.browser().api.public.page.query({ shareId: share!.url.split("/").pop()! });
    return found.index?.map((entry) => entry.title);
  };
  expect(await open(true)).toEqual(["Two", "One", "Deep", "Stock"]);
  expect(await open(false)).toEqual([]);

  // In a copy and in an export the tree is the one of whoever makes it.
  const { id: copy } = await bob.api.pages.duplicate.mutate({ id });
  expect(await tree(copy)).toEqual(["Two", "One", "Deep", "Stock"]);
  const zip = unzipSync(new Uint8Array((await bob.request("GET", `/export/${id}`)).rawPayload));
  expect(strFromU8(zip["Index.md"]!)).toBe("# Index\n\n- [Two](Index/Two.md)\n- [One](Index/One.md)\n  - [Deep](Index/One/Deep.md)\n- [Stock](Index/Stock.csv)\n");
  const all = unzipSync(new Uint8Array((await ada.request("GET", "/export/workspace")).rawPayload));
  expect(JSON.parse(strFromU8(all[`pages/${id}.json`]!))).toMatchObject({ index: true });
  expect(strFromU8(all[`pages/${id}.md`]!)).toContain(`- [One](${one}.md)\n  - [Deep](`);
  expect(strFromU8(all[`pages/${id}.md`]!)).not.toContain("Secret");

  // The archive keeps the tree readable.
  await ada.api.pages.archive.mutate({ id });
  expect(await tree(id)).toContain("Deep");
});

test("who may do it", async () => {
  const id = await page("Rules");
  await write(id, "Keep this");
  await ada.api.sharing.setAccess.mutate({ id, access: "workspace", workspaceLevel: "comment" });
  await expect(turn(id, true, bob)).rejects.toThrow();
  await ada.api.sharing.setAccess.mutate({ id, access: "private" });
  await expect(turn(id, true, bob)).rejects.toThrow(/not|exist/i);
  await expect(tree(id, bob)).rejects.toThrow();
  await ada.api.pages.update.mutate({ id, locked: true });
  await expect(turn(id)).rejects.toThrow("locked");
  await expect(turn(await page("Table", undefined, { kind: "database" }))).rejects.toThrow("database");
  expect(await text(id)).toContain("Keep this");
});
