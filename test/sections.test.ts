import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Pick<Awaited<ReturnType<TestServer["join"]>>, "api">;
let ada: Person;
let bob: Person;
let gil: Person & { id: string };
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  [bob, gil] = [await s.join("Bob"), await s.join("Gil", "guest")];
});
afterAll(() => s.stop());

const names = async (who: Person) => (await who.api.sections.list.query()).map((section) => section.name);
const add = async (name: string) => (await ada.api.sections.create.mutate({ name })).id;
const first = async () => (await ada.api.sections.list.query())[0]!.id;
/** The id of the open section a page is in, or the kind of list. Undefined when the person does not see it. */
const placeOf = async (who: Person, id: string) => {
  const page = (await who.api.pages.tree.query()).find((entry) => entry.id === id);
  return page && (page.sectionId ?? page.section);
};

test("a workspace starts with one section, and only administrators can change that", async () => {
  expect(await names(bob)).toEqual(["Workspace"]);
  const start = (await bob.api.pages.tree.query()).find((page) => page.title === "Getting started")!;
  expect(start.sectionId).toBe(await first());
  expect(await names(gil)).toEqual([]);
  const id = await first();
  await expect(bob.api.sections.create.mutate({ name: "Mine" })).rejects.toThrow("administrators");
  await expect(bob.api.sections.rename.mutate({ id, name: "Mine" })).rejects.toThrow("administrators");
  await expect(bob.api.sections.move.mutate({ id, afterId: null })).rejects.toThrow("administrators");
  await expect(bob.api.sections.remove.mutate({ id, moveTo: id })).rejects.toThrow("administrators");
});

test("add, rename and sort them", async () => {
  const [product, people] = [await add("Product"), await add(" People ")];
  expect(await names(bob)).toEqual(["Workspace", "Product", "People"]);
  await ada.api.sections.move.mutate({ id: people, afterId: null });
  await ada.api.sections.move.mutate({ id: product, afterId: people });
  expect(await names(bob)).toEqual(["People", "Product", "Workspace"]);
  await ada.api.sections.rename.mutate({ id: people, name: "Team" });
  await ada.api.sections.rename.mutate({ id: people, name: "team" });
  await expect(ada.api.sections.rename.mutate({ id: people, name: "product" })).rejects.toThrow("already a section");
  await expect(add("Workspace")).rejects.toThrow("already a section");
  await expect(add("private")).rejects.toThrow("already has a meaning");
  await expect(add("  ")).rejects.toThrow("Give the section a name");
  expect(await names(bob)).toEqual(["team", "Product", "Workspace"]);
});

test("pages are added, moved, copied and imported into a section", async () => {
  const [design, sales] = [await add("Design"), await add("Sales")];
  const { id } = await bob.api.pages.create.mutate({ title: "Logo", section: design });
  expect([await placeOf(ada, id), await placeOf(bob, id)]).toEqual([design, design]);
  expect(await placeOf(ada, (await bob.api.pages.duplicate.mutate({ id })).id)).toBe(design);

  await bob.api.pages.move.mutate({ id, parentId: null, section: sales });
  expect(await placeOf(ada, id)).toBe(sales);
  // Only its position changes.
  await bob.api.pages.move.mutate({ id, parentId: null, afterId: null });
  expect(await placeOf(ada, id)).toBe(sales);
  await bob.api.pages.move.mutate({ id, parentId: null, section: "private" });
  expect([await placeOf(ada, id), await placeOf(bob, id)]).toEqual([undefined, "private"]);
  // Opened from the sharing panel, it goes back to where it was.
  await bob.api.sharing.setAccess.mutate({ id, access: "workspace" });
  expect(await placeOf(ada, id)).toBe(sales);

  const inside = (await bob.api.pages.create.mutate({ title: "Draft", parentId: id })).id;
  await bob.api.pages.move.mutate({ id: inside, parentId: null, section: design });
  expect(await placeOf(ada, inside)).toBe(design);
  await bob.api.pages.move.mutate({ id: inside, parentId: id });
  expect(await placeOf(ada, inside)).toBeNull();

  const { ids } = await bob.api.pages.import.mutate({ section: sales, files: [{ name: "a.md", content: "# Offer" }, { name: "b.csv", content: "Name\nx" }] });
  for (const page of ids) expect(await placeOf(ada, page)).toBe(sales);
  const mine = await bob.api.pages.import.mutate({ section: "private", files: [{ name: "a.md", content: "# Notes" }] });
  expect(await placeOf(bob, mine.ids[0]!)).toBe("private");

  const template = await ada.api.pages.saveAsTemplate.mutate({ id });
  expect(await placeOf(ada, (await bob.api.pages.create.mutate({ templateId: template.id, section: design })).id)).toBe(design);

  const nowhere = crypto.randomUUID();
  await expect(bob.api.pages.create.mutate({ section: nowhere })).rejects.toThrow("no longer exists");
  await expect(bob.api.pages.move.mutate({ id, parentId: null, section: nowhere })).rejects.toThrow("no longer exists");
  expect(await placeOf(ada, id)).toBe(sales);
});

test("moving to another section takes edit access, and guests cannot do it", async () => {
  const section = await add("Rules");
  const { id } = await ada.api.pages.create.mutate({ title: "Handbook", section });
  await ada.api.sharing.setAccess.mutate({ id, access: "workspace", workspaceLevel: "edit" });
  await ada.api.sharing.grant.mutate({ id, userIds: [gil.id], level: "edit" });
  await bob.api.pages.move.mutate({ id, parentId: null, section: await first() });
  expect(await placeOf(ada, id)).toBe(await first());
  await expect(gil.api.pages.move.mutate({ id, parentId: null, section })).rejects.toThrow("Guests");
  await expect(gil.api.pages.create.mutate({ section })).rejects.toThrow("Guests");
  expect(await placeOf(gil, id)).toBe("shared");
  await ada.api.sharing.setAccess.mutate({ id, access: "workspace", workspaceLevel: "view" });
  await expect(bob.api.pages.move.mutate({ id, parentId: null, section })).rejects.toThrow("permission");
});

test("deleting a section moves its pages, also the archived and trashed ones", async () => {
  const [old, next] = [await add("Old"), await add("Next")];
  const page = async (title: string) => (await bob.api.pages.create.mutate({ title, section: old })).id;
  const [open, archived, trashed] = [await page("Open"), await page("Archived"), await page("Trashed")];
  await bob.api.pages.archive.mutate({ id: archived });
  await bob.api.pages.trash.mutate({ id: trashed });
  await expect(ada.api.sections.remove.mutate({ id: old, moveTo: old })).rejects.toThrow("another section");
  await ada.api.sections.remove.mutate({ id: old, moveTo: next });
  expect(await names(bob)).not.toContain("Old");
  await bob.api.pages.unarchive.mutate({ id: archived });
  await bob.api.pages.restore.mutate({ id: trashed });
  for (const id of [open, archived, trashed]) expect(await placeOf(ada, id)).toBe(next);
  await expect(ada.api.sections.remove.mutate({ id: old, moveTo: next })).rejects.toThrow("no longer exists");
});

test("a workspace from before keeps its pages in a section called Workspace", async () => {
  const folder = new URL("../server/db/migrations/", import.meta.url);
  const migrations = readdirSync(folder).filter((name) => name.endsWith(".sql")).sort();
  const run = async (db: PGlite, name: string) => db.exec(readFileSync(new URL(name, folder), "utf8"));
  const db = new PGlite();
  for (const name of migrations.filter((entry) => entry < "0004")) await run(db, name);
  await db.exec(`
    insert into workspace (name) values ('Old');
    insert into pages (title, position, access, is_template) values ('Open', 'a0', 'workspace', false), ('Mine', 'a1', 'private', false), ('Pattern', 'a2', 'workspace', true);
    insert into pages (title, position, parent_id) select 'Inside', 'a0', id from pages where title = 'Open';
  `);
  await run(db, "0004_sections.sql");
  const { rows } = await db.query("select p.title, s.name from pages p left join sections s on s.id = p.section_id order by p.title");
  expect(rows).toEqual([{ title: "Inside", name: null }, { title: "Mine", name: null }, { title: "Open", name: "Workspace" }, { title: "Pattern", name: null }]);
  await db.close();
});
