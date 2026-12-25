import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fromMarkdown } from "../shared/editor/markdown.ts";
import { startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Pick<Awaited<ReturnType<TestServer["join"]>>, "api" | "request">;
let ada: Person;
let bob: Person;
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  bob = await s.join("Bob");
});
afterAll(() => s.stop());

const page = async (title: string, parentId?: string, more: object = {}, who = ada) =>
  (await who.api.pages.create.mutate({ title, ...(parentId ? { parentId } : { section: "workspace" as const }), ...more })).id;
const inTree = async (id: string, who = ada) => (await who.api.pages.tree.query()).some((entry) => entry.id === id);
const entry = async (id: string, who = ada) => (await who.api.pages.archived.query()).find((found) => found.id === id);
const archive = (id: string, who = ada) => who.api.pages.archive.mutate({ id });
const restore = (id: string, who = ada) => who.api.pages.unarchive.mutate({ id });
const write = async (id: string, markdown: string) => {
  const { user } = await ada.api.auth.status.query();
  await s.app.docs.replace(id, { id: user!.id, role: user!.role }, fromMarkdown(markdown));
};

test("archiving takes the pages inside along, and restoring puts all of them back in place", async () => {
  const [first, top, last] = [await page("First"), await page("Top"), await page("Last")];
  const child = await page("Child", top);
  await archive(top, bob);
  expect([await inTree(top), await inTree(child), await inTree(first)]).toEqual([false, false, true]);
  expect(await entry(top, bob)).toMatchObject({ parentId: null, placeholder: false, canRestore: true });
  expect(await entry(child)).toMatchObject({ parentId: top, placeholder: false, canRestore: false });
  await expect(restore(child)).rejects.toThrow("archived with");
  await restore(top, bob);
  const order = (await ada.api.pages.tree.query()).filter((found) => [first, top, last].includes(found.id)).sort((a, b) => (a.position < b.position ? -1 : 1));
  expect(order.map((found) => found.title)).toEqual(["First", "Top", "Last"]);
  expect(await inTree(child)).toBe(true);
  expect(await entry(top)).toBeUndefined();
});

test("an archived page can be read, but nothing about it can change", async () => {
  const id = await page("Frozen");
  await write(id, "Cold facts");
  const { id: comment } = await ada.api.comments.create.mutate({ pageId: id, body: "Before" });
  const other = await page("Other");
  await archive(id);
  const found = await ada.api.pages.get.query({ id });
  expect(found.archived).toMatchObject({ first: null });
  expect(await ada.api.comments.list.query({ pageId: id })).toHaveLength(1);
  const a = ada.api;
  for (const change of [
    () => a.pages.update.mutate({ id, title: "x" }),
    () => a.pages.create.mutate({ title: "x", parentId: id }),
    () => a.pages.import.mutate({ parentId: id, files: [{ name: "a.md", content: "x" }] }),
    () => a.pages.move.mutate({ id, parentId: other }),
    () => a.pages.move.mutate({ id: other, parentId: id }),
    () => a.pages.duplicate.mutate({ id }),
    () => a.pages.saveAsTemplate.mutate({ id }),
    () => a.pages.archive.mutate({ id }),
    () => a.comments.create.mutate({ pageId: id, body: "After" }),
    () => a.comments.delete.mutate({ id: comment }),
    () => a.sharing.setAccess.mutate({ id, access: "private" }),
    () => a.sharing.setPublic.mutate({ id, enabled: true }),
  ]) await expect(change(), change.toString()).rejects.toThrow("archived");
  const zip = unzipSync(new Uint8Array((await ada.request("GET", `/export/${id}`)).rawPayload));
  expect(Object.keys(zip)).toContain("Frozen.md");
});

test("search finds archived pages only when asked, and lists them last", async () => {
  const [old, current] = [await page("Zebra crossing"), await page("Crossing with a zebra")];
  await archive(old);
  expect((await ada.api.pages.search.query({ query: "zebra" })).map((found) => found.id)).toEqual([current]);
  expect((await ada.api.pages.search.query({ query: "zebra", archived: true })).map((found) => [found.id, found.archived])).toEqual([[current, false], [old, true]]);
});

test("favorites, recent pages, backlinks and public links leave archived pages out, and get them back", async () => {
  const [id, target] = [await page("Shown"), await page("Target")];
  await write(id, "x");
  await ada.api.pages.setFavorite.mutate({ id, favorite: true });
  await ada.api.pages.visit.mutate({ id });
  await ada.api.sharing.setPublic.mutate({ id, enabled: true });
  const shareId = (await ada.api.sharing.get.query({ id })).share!.url.split("/").at(-1)!;
  const { user } = await ada.api.auth.status.query();
  await s.app.docs.append(id, { id: user!.id, role: user!.role }, "subpage", { pageid: target });
  const seen = async () => [
    (await ada.api.pages.favorites.query()).some((found) => found.id === id),
    (await ada.api.pages.recent.query()).some((found) => found.id === id),
    (await ada.api.pages.get.query({ id: target })).backlinks.some((found) => found.id === id),
    await bob.api.public.page.query({ shareId }).then(() => true, () => false),
  ];
  expect(await seen()).toEqual([true, true, true, true]);
  await archive(id);
  expect(await seen()).toEqual([false, false, false, false]);
  await restore(id);
  expect(await seen()).toEqual([true, true, true, true]);
});

describe("the hierarchy", () => {
  test("shows live parents as empty placeholders, in place", async () => {
    const top = await page("Company");
    const middle = await page("Team", top, { icon: "🐝" });
    const [one, two] = [await page("One", middle), await page("Two", middle)];
    const bystander = await page("Bystander", top);
    await archive(two);
    await archive(one);
    expect(await entry(top)).toMatchObject({ title: "Company", parentId: null, placeholder: true, canRestore: false, archivedAt: null });
    expect(await entry(middle)).toMatchObject({ title: "Team", icon: "🐝", parentId: top, placeholder: true });
    expect(await entry(bystander)).toBeUndefined();
    const listed = (await ada.api.pages.archived.query()).filter((found) => found.parentId === middle);
    expect(listed.map((found) => found.title)).toEqual(["One", "Two"]);
    // The originals are untouched, and the placeholders follow them.
    expect([await inTree(top), await inTree(middle)]).toEqual([true, true]);
    await ada.api.pages.update.mutate({ id: middle, title: "New team" });
    expect((await entry(middle))?.title).toBe("New team");

    await expect(bob.api.members.updateWorkspace.mutate({ archiveHierarchy: false })).rejects.toThrow();
    await ada.api.members.updateWorkspace.mutate({ archiveHierarchy: false });
    expect([await entry(top), await entry(middle)]).toEqual([undefined, undefined]);
    expect(await entry(one)).toMatchObject({ parentId: null, canRestore: true });
    await ada.api.members.updateWorkspace.mutate({ archiveHierarchy: true });

    // A placeholder becomes the real thing, and goes when nothing below it is archived.
    await archive(middle);
    expect(await entry(middle)).toMatchObject({ placeholder: false, canRestore: true, parentId: top });
    expect(await entry(one)).toMatchObject({ canRestore: false });
    expect((await ada.api.pages.get.query({ id: one })).archived?.first).toEqual({ id: middle, title: "New team" });
    await expect(restore(one)).rejects.toThrow("Restore that one first");
    await restore(middle);
    expect([await inTree(middle), await inTree(one)]).toEqual([true, false]);
    await restore(one);
    await restore(two);
    expect(await entry(top)).toBeUndefined();
  });

  test("never shows a page that this person cannot open", async () => {
    const hidden = await page("Salaries", undefined, { section: "private" });
    const [inside, secret] = [await page("For Bob", hidden), await page("Not for Bob", hidden)];
    const { user } = await bob.api.auth.status.query();
    await ada.api.sharing.grant.mutate({ id: inside, userIds: [user!.id], level: "view" });
    await archive(inside);
    await archive(secret);
    expect(await entry(inside, bob)).toMatchObject({ parentId: null, canRestore: false });
    expect(JSON.stringify(await bob.api.pages.archived.query())).not.toMatch(/Salaries|Not for Bob/);
    await expect(restore(inside, bob)).rejects.toThrow();
    await expect(restore(secret, bob)).rejects.toThrow("does not exist");
    expect(await entry(hidden)).toMatchObject({ placeholder: true });
  });
});

test("rows of a database leave it when archived, and stay in it when the database is", async () => {
  const id = await page("Stock", undefined, { kind: "database" });
  const [flour, salt] = [await page("Flour", id), await page("Salt", id)];
  const rows = async () => (await ada.api.databases.get.query({ id })).rows.map((row) => row.title);
  await archive(salt);
  expect(await rows()).toEqual(["Flour"]);
  expect(await entry(salt)).toMatchObject({ parentId: id });
  await archive(id);
  expect(await rows()).toEqual(["Flour"]);
  expect((await ada.api.databases.get.query({ id })).level).toBe("view");
  expect(await entry(flour)).toBeUndefined();
  await expect(ada.api.databases.addProperty.mutate({ databaseId: id, name: "x", type: "text" })).rejects.toThrow("archived");
  await restore(id);
  await restore(salt);
  expect((await rows()).sort()).toEqual(["Flour", "Salt"]);
});

test("the trash takes archived pages along and gives them back", async () => {
  const top = await page("Shelf");
  const [old, plain] = [await page("Old", top), await page("Plain", top)];
  await archive(old);
  expect(await ada.api.pages.trash.mutate({ id: top })).toEqual({ archived: 1 });
  expect(await entry(old)).toBeUndefined();
  await ada.api.pages.restore.mutate({ id: top });
  expect([await inTree(top), await inTree(plain), await inTree(old)]).toEqual([true, true, false]);
  expect(await entry(old)).toMatchObject({ canRestore: true });

  await ada.api.pages.trash.mutate({ id: old });
  expect(await entry(old)).toBeUndefined();
  await ada.api.pages.restore.mutate({ id: old });
  expect(await entry(old)).toMatchObject({ canRestore: true });

  // Trashed first, then the page above archived and trashed: it comes back alone, and not archived.
  await ada.api.pages.trash.mutate({ id: plain });
  await archive(top);
  await ada.api.pages.trash.mutate({ id: top });
  await ada.api.pages.restore.mutate({ id: plain });
  expect(await inTree(plain)).toBe(true);
  expect((await ada.api.pages.get.query({ id: plain })).archived).toBeNull();
});

test("a page that returns still has a position of its own", async () => {
  const top = await page("Order");
  const [a, b] = [await page("A", top), await page("B", top)];
  await page("C", top);
  for (const [hide, back] of [
    [() => archive(b), () => restore(b)],
    [() => ada.api.pages.trash.mutate({ id: b }), () => ada.api.pages.restore.mutate({ id: b })],
  ] as const) {
    await hide();
    const next = await page("Between", top, { afterId: a });
    await back();
    const positions = (await ada.api.pages.tree.query()).filter((found) => found.parentId === top).map((found) => found.position);
    expect(new Set(positions).size).toBe(positions.length);
    await page("After", top, { afterId: next });
  }
});

test("copies and exports of a page leave its archived pages out", async () => {
  const top = await page("Binder");
  await archive(await page("Gone", top));
  await page("Here", top);
  const { id } = await ada.api.pages.duplicate.mutate({ id: top });
  expect((await ada.api.pages.tree.query()).filter((found) => found.parentId === id).map((found) => found.title)).toEqual(["Here"]);
  const names = Object.keys(unzipSync(new Uint8Array((await ada.request("GET", `/export/${top}`)).rawPayload)));
  expect(names.some((name) => name.includes("Here"))).toBe(true);
  expect(names.some((name) => name.includes("Gone"))).toBe(false);
});
