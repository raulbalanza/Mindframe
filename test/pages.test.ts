import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { eq } from "drizzle-orm";
import { pageContent, pages } from "../server/db/index.ts";
import { fromMarkdown } from "../shared/editor/markdown.ts";
import { plainText, walk, type JsonNode } from "../shared/editor/json.ts";
import { cleanUp } from "../server/server.ts";
import { startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Awaited<ReturnType<TestServer["join"]>>;
let ada: TestServer["admin"];
let bob: Person;
let gil: Person;
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  [bob, gil] = [await s.join("Bob"), await s.join("Gil", "guest")];
});
afterAll(() => s.stop());

const adaActor = async () => {
  const { user } = await ada.api.auth.status.query();
  return { id: user!.id, role: user!.role };
};
const write = async (pageId: string, markdown: string) => s.app.docs.replace(pageId, await adaActor(), fromMarkdown(markdown));
const upload = (who: { request: Person["request"] }, name: string, type: string, content: string, query = "") =>
  who.request("POST", `/files${query}`, {
    headers: { "content-type": "multipart/form-data; boundary=XX" },
    body: `--XX\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n--XX--\r\n`,
  });

test("the workspace can have an uploaded picture as its icon", async () => {
  const icon = async () => {
    const { workspace } = await bob.api.auth.status.query();
    return [workspace!.icon, workspace!.iconFileId];
  };
  const { id } = (await upload(ada, "logo.svg", "image/svg+xml", "<svg/>")).json() as { id: string };
  await ada.api.members.updateWorkspace.mutate({ icon: "🌲" });
  await ada.api.members.updateWorkspace.mutate({ iconFileId: id });
  expect(await icon()).toEqual([null, id]);
  expect((await bob.request("GET", `/files/${id}`)).headers["content-security-policy"]).toContain("sandbox");
  // Other settings leave it alone.
  await ada.api.members.updateWorkspace.mutate({ name: "Test" });
  expect(await icon()).toEqual([null, id]);

  const page = await ada.api.pages.create.mutate({ title: "Secret logo" });
  const hidden = (await upload(ada, "a.png", "image/png", "x", `?pageId=${page.id}`)).json() as { id: string };
  await expect(ada.api.members.updateWorkspace.mutate({ iconFileId: hidden.id })).rejects.toThrow("Upload it again");
  await expect(bob.api.members.updateWorkspace.mutate({ iconFileId: id })).rejects.toThrow("administrators");

  await ada.api.members.updateWorkspace.mutate({ icon: "🌲" });
  expect(await icon()).toEqual(["🌲", null]);
  await ada.api.members.updateWorkspace.mutate({ iconFileId: id });
  await ada.api.members.updateWorkspace.mutate({ icon: null });
  expect(await icon()).toEqual([null, null]);
});

test("a new workspace has a starting page with a database in it", async () => {
  const tree = await ada.api.pages.tree.query();
  const start = tree.find((page) => page.title === "Getting started")!;
  expect(start.section).toBe("workspace");
  const tasks = tree.find((page) => page.title === "Tasks")!;
  expect(tasks.parentId).toBe(start.id);
  const database = await ada.api.databases.get.query({ id: tasks.id });
  expect(database.rows).toHaveLength(3);
  expect(database.views.map((view) => view.type)).toEqual(["table", "board", "calendar"]);
});

describe("who sees what", () => {
  test("private pages are invisible to others, everywhere", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "Diary zebra" });
    await write(id, "a very unusual word: quokka");
    expect((await bob.api.pages.tree.query()).some((page) => page.id === id)).toBe(false);
    await expect(bob.api.pages.get.query({ id })).rejects.toThrow("does not exist");
    await expect(bob.api.pages.update.mutate({ id, title: "x" })).rejects.toThrow("does not exist");
    await expect(bob.api.comments.list.query({ pageId: id })).rejects.toThrow();
    await expect(bob.api.pages.revisions.query({ id })).rejects.toThrow();
    expect(await bob.api.pages.search.query({ query: "quokka" })).toEqual([]);
    expect(await bob.api.pages.titles.query({ ids: [id] })).toEqual([]);
    expect((await bob.request("GET", `/export/${id}`)).statusCode).toBe(404);
    expect((await ada.api.pages.search.query({ query: "quok" }))[0]).toMatchObject({ id, title: "Diary zebra" });
    expect((await ada.api.pages.search.query({ query: "zeb" }))[0]?.id).toBe(id);
  });

  test("sharing gives exactly the chosen level", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "Plan" });
    await ada.api.sharing.grant.mutate({ id, userIds: [bob.id], level: "comment" });
    expect((await bob.api.pages.tree.query()).find((page) => page.id === id)?.section).toBe("shared");
    await expect(bob.api.pages.update.mutate({ id, title: "x" })).rejects.toThrow("permission");
    await expect(bob.api.sharing.grant.mutate({ id, userIds: [gil.id], level: "full" })).rejects.toThrow("permission");
    await bob.api.comments.create.mutate({ pageId: id, body: "Looks good" });
    await ada.api.sharing.grant.mutate({ id, userIds: [bob.id], level: "edit" });
    await bob.api.pages.update.mutate({ id, title: "Plan B" });
    await ada.api.sharing.revoke.mutate({ id, userId: bob.id });
    await expect(bob.api.pages.get.query({ id })).rejects.toThrow("does not exist");
  });

  test("guests only see what was shared with them", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "Team page", section: "workspace" });
    const child = await ada.api.pages.create.mutate({ title: "Child", parentId: id });
    expect((await bob.api.pages.tree.query()).some((page) => page.id === child.id)).toBe(true);
    expect(await gil.api.pages.tree.query()).toEqual([]);
    await ada.api.sharing.grant.mutate({ id: child.id, userIds: [gil.id], level: "view" });
    expect((await gil.api.pages.tree.query()).map((page) => page.id)).toEqual([child.id]);
    // The breadcrumb must not give away the parent.
    expect((await gil.api.pages.get.query({ id: child.id })).breadcrumb).toEqual([]);
    await expect(gil.api.pages.create.mutate({ title: "x", section: "workspace" })).rejects.toThrow("Guests");
    expect((await gil.api.members.list.query()).find((m) => m.name === "Ada")?.email).toBeNull();
  });

  test("restricting a page someone else made keeps both people in", async () => {
    const parent = await ada.api.pages.create.mutate({ title: "Shared space", section: "workspace" });
    const page = await bob.api.pages.create.mutate({ title: "Bob's", parentId: parent.id });
    await ada.api.sharing.setAccess.mutate({ id: page.id, access: "private" });
    expect((await ada.api.pages.get.query({ id: page.id })).level).toBe("full");
    expect((await bob.api.pages.get.query({ id: page.id })).level).toBe("full");
    const eve = await s.join("Eve");
    await expect(eve.api.pages.get.query({ id: page.id })).rejects.toThrow("does not exist");
  });

  test("public links show the page and nothing private", async () => {
    const root = await ada.api.pages.create.mutate({ title: "Public root" });
    const open = await ada.api.pages.create.mutate({ title: "Open child", parentId: root.id, addToParent: true });
    const secret = await ada.api.pages.create.mutate({ title: "Secret child", parentId: root.id, addToParent: true });
    await ada.api.sharing.setAccess.mutate({ id: secret.id, access: "private" });
    const other = await ada.api.pages.create.mutate({ title: "Unrelated" });
    await ada.api.sharing.setPublic.mutate({ id: root.id, enabled: true });
    const shareId = (await ada.api.sharing.get.query({ id: root.id })).share!.url.split("/").pop()!;
    const visitor = s.browser().api;
    const page = await visitor.public.page.query({ shareId });
    expect(page.title).toBe("Public root");
    expect(page.links.map((link) => link.title)).toEqual(["Open child"]);
    expect((await visitor.public.page.query({ shareId, pageId: open.id })).breadcrumb[0]?.title).toBe("Public root");
    await expect(visitor.public.page.query({ shareId, pageId: secret.id })).rejects.toThrow();
    await expect(visitor.public.page.query({ shareId, pageId: other.id })).rejects.toThrow();
    await ada.api.sharing.setPublic.mutate({ id: root.id, enabled: true, includeSubpages: false });
    await expect(visitor.public.page.query({ shareId, pageId: open.id })).rejects.toThrow();
    await ada.api.sharing.setPublic.mutate({ id: root.id, enabled: false });
    await expect(visitor.public.page.query({ shareId })).rejects.toThrow();
  });
});

describe("the page tree", () => {
  test("moving keeps order and refuses loops", async () => {
    const parent = await ada.api.pages.create.mutate({ title: "P" });
    const ids: string[] = [];
    for (const title of ["a", "b", "c"]) ids.push((await ada.api.pages.create.mutate({ title, parentId: parent.id })).id);
    const order = async () =>
      (await ada.api.pages.tree.query()).filter((page) => page.parentId === parent.id).sort((x, y) => (x.position < y.position ? -1 : 1)).map((page) => page.title).join("");
    await ada.api.pages.move.mutate({ id: ids[2]!, parentId: parent.id, afterId: null });
    expect(await order()).toBe("cab");
    await ada.api.pages.move.mutate({ id: ids[2]!, parentId: parent.id, afterId: ids[0]! });
    expect(await order()).toBe("acb");
    const deep = await ada.api.pages.create.mutate({ title: "deep", parentId: ids[0]! });
    await expect(ada.api.pages.move.mutate({ id: parent.id, parentId: deep.id })).rejects.toThrow("inside itself");
    await ada.api.pages.move.mutate({ id: ids[1]!, parentId: null, section: "workspace" });
    expect((await bob.api.pages.tree.query()).find((page) => page.id === ids[1])?.section).toBe("workspace");
    await ada.api.pages.move.mutate({ id: ids[1]!, parentId: null, section: "private" });
    expect((await bob.api.pages.tree.query()).some((page) => page.id === ids[1])).toBe(false);
  });

  test("trash, restore and delete for good", async () => {
    const parent = await ada.api.pages.create.mutate({ title: "Old" });
    const child = await ada.api.pages.create.mutate({ title: "Old child", parentId: parent.id });
    const file = (await upload(ada, "a.txt", "text/plain", "hello", `?pageId=${child.id}`)).json() as { id: string };
    await ada.api.pages.trash.mutate({ id: parent.id });
    expect((await ada.api.pages.tree.query()).some((page) => page.id === child.id)).toBe(false);
    expect((await ada.api.pages.trashed.query()).map((page) => page.id)).toContain(parent.id);
    await ada.api.pages.restore.mutate({ id: parent.id });
    expect((await ada.api.pages.tree.query()).some((page) => page.id === child.id)).toBe(true);
    await expect(ada.api.pages.destroy.mutate({ id: parent.id })).rejects.toThrow("trash first");
    await ada.api.pages.trash.mutate({ id: child.id });
    await ada.api.pages.trash.mutate({ id: parent.id });
    await ada.api.pages.restore.mutate({ id: child.id });
    // Its parent is still in the trash, so it moves to the top.
    expect((await ada.api.pages.get.query({ id: child.id })).parentId).toBeNull();
    await ada.api.pages.trash.mutate({ id: child.id });
    await ada.api.pages.destroy.mutate({ id: child.id });
    expect((await ada.request("GET", `/files/${file.id}`)).statusCode).toBe(404);
    await s.app.db.update(pages).set({ trashedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(pages.id, parent.id));
    await cleanUp(s.app);
    await expect(ada.api.pages.get.query({ id: parent.id })).rejects.toThrow("does not exist");
  });

  test("a copy points at its own children, properties and files", async () => {
    const source = await ada.api.pages.create.mutate({ title: "Source" });
    const database = await ada.api.pages.create.mutate({ title: "Items", kind: "database", parentId: source.id, addToParent: true });
    const property = (await ada.api.databases.get.query({ id: database.id })).properties[0]!;
    await ada.api.pages.create.mutate({ title: "Row", parentId: database.id, properties: { [property.id]: "done" } });
    const copy = await ada.api.pages.duplicate.mutate({ id: source.id });
    const inner = (await ada.api.pages.tree.query()).find((page) => page.parentId === copy.id)!;
    const copied = await ada.api.databases.get.query({ id: inner.id });
    expect(copied.properties[0]!.id).not.toBe(property.id);
    expect(copied.rows[0]!.properties).toEqual({ [copied.properties[0]!.id]: "done" });
    const targets: unknown[] = [];
    walk(await s.app.docs.read(copy.id), (node) => node.type === "databaseBlock" && targets.push(node.attrs?.pageid));
    expect(targets).toEqual([inner.id]);
  });
});

describe("page bodies", () => {
  test("edits are stored, searchable, linked and can be undone from the history", async () => {
    const target = await ada.api.pages.create.mutate({ title: "Target" });
    const { id } = await ada.api.pages.create.mutate({ title: "Notes" });
    await write(id, "first version");
    const doc: JsonNode = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "second " }, { type: "mention", attrs: { kind: "page", target: target.id, label: "Target" } }] }] };
    await s.app.docs.replace(id, await adaActor(), doc);
    const [stored] = await s.app.db.select().from(pageContent).where(eq(pageContent.pageId, id));
    expect(stored!.text).toBe("second Target");
    expect((await ada.api.pages.get.query({ id: target.id })).backlinks.map((link) => link.id)).toEqual([id]);
    const versions = await ada.api.pages.revisions.query({ id });
    const oldest = versions.at(-1)!;
    expect(plainText((await ada.api.pages.revision.query({ id, revisionId: oldest.id })).body)).toBe("first version");
    await ada.api.pages.restoreRevision.mutate({ id, revisionId: oldest.id });
    expect(plainText(await s.app.docs.read(id))).toBe("first version");
    expect((await ada.api.pages.revisions.query({ id })).length).toBeGreaterThan(versions.length);
  });

  test("a mention notifies once, and only people who can open the page", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "Mentions" });
    const mention = (person: string, key: string): JsonNode => ({ type: "paragraph", content: [{ type: "mention", attrs: { kind: "user", target: person, label: "x", key } }] });
    await s.app.docs.replace(id, await adaActor(), { type: "doc", content: [mention(bob.id, "k1")] });
    expect((await bob.api.notifications.list.query()).filter((n) => n.pageId === id)).toHaveLength(0);
    await ada.api.sharing.grant.mutate({ id, userIds: [bob.id], level: "view" });
    for (let i = 0; i < 2; i++) await s.app.docs.replace(id, await adaActor(), { type: "doc", content: [mention(bob.id, "k1"), { type: "paragraph" }] });
    const types = (await bob.api.notifications.list.query()).filter((n) => n.pageId === id).map((n) => n.type);
    expect(types.sort()).toEqual(["mention", "share"]);
    expect(await bob.api.notifications.unread.query()).toBeGreaterThanOrEqual(2);
    await bob.api.notifications.markRead.mutate({});
    expect(await bob.api.notifications.unread.query()).toBe(0);
  });
});

describe("databases", () => {
  test("properties, values, conversion and views", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "Books", kind: "database", section: "workspace" });
    const tag = await ada.api.databases.addProperty.mutate({ databaseId: id, name: "Genre", type: "text" });
    const row = await ada.api.pages.create.mutate({ title: "Dune", parentId: id });
    await ada.api.databases.setValue.mutate({ rowId: row.id, propertyId: tag.id, value: "Sci-fi" });
    await ada.api.databases.updateProperty.mutate({ id: tag.id, type: "select" });
    const database = await ada.api.databases.get.query({ id });
    const property = database.properties.find((p) => p.id === tag.id)!;
    const option = property.config.options![0]!;
    expect(option.name).toBe("Sci-fi");
    expect(database.rows[0]!.properties[tag.id]).toBe(option.id);
    await expect(ada.api.databases.setValue.mutate({ rowId: row.id, propertyId: tag.id, value: "unknown" })).rejects.toThrow("no such option");

    const person = await ada.api.databases.addProperty.mutate({ databaseId: id, name: "Reader", type: "person" });
    await Promise.all([
      ada.api.databases.setValue.mutate({ rowId: row.id, propertyId: person.id, value: [bob.id] }),
      bob.api.databases.setValue.mutate({ rowId: row.id, propertyId: tag.id, value: null }),
    ]);
    expect((await ada.api.databases.get.query({ id })).rows[0]!.properties).toEqual({ [database.properties.find((p) => p.type === "status")!.id]: "todo", [person.id]: [bob.id] });
    expect((await bob.api.notifications.list.query())[0]).toMatchObject({ type: "assigned", excerpt: "Reader" });

    const board = await ada.api.databases.addView.mutate({ databaseId: id, name: "Board", type: "board" });
    expect(board.config.groupBy).toBe(database.properties.find((p) => p.type === "status")!.id);
    await ada.api.databases.updateView.mutate({ id: board.id, config: { wrap: true } });
    const views = (await ada.api.databases.get.query({ id })).views;
    expect(views.find((view) => view.id === board.id)!.config).toMatchObject({ groupBy: board.config.groupBy, wrap: true });
    await ada.api.databases.deleteView.mutate({ id: views[0]!.id });
    await expect(ada.api.databases.deleteView.mutate({ id: board.id })).rejects.toThrow("at least one view");
    await ada.api.databases.deleteProperty.mutate({ id: person.id });
    expect((await ada.api.databases.get.query({ id })).rows[0]!.properties).not.toHaveProperty(person.id);
  });
});

describe("files, import and export", () => {
  test("files follow the permissions of their page", async () => {
    const { id } = await ada.api.pages.create.mutate({ title: "With file" });
    expect((await upload(bob, "x.txt", "text/plain", "x", `?pageId=${id}`)).statusCode).toBe(403);
    const svg = (await upload(ada, "x.svg", "image/svg+xml", "<svg onload='alert(1)'/>", `?pageId=${id}`)).json() as { id: string };
    const html = (await upload(ada, "x.html", "text/html", "<script>alert(1)</script>", `?pageId=${id}`)).json() as { id: string };
    expect((await bob.request("GET", `/files/${svg.id}`)).statusCode).toBe(404);
    expect((await ada.request("GET", `/files/${svg.id}`)).headers["content-security-policy"]).toContain("sandbox");
    const page = await ada.request("GET", `/files/${html.id}`);
    expect(page.headers["content-type"]).toBe("application/octet-stream");
    expect(page.headers["content-disposition"]).toContain("attachment");
    const part = await ada.request("GET", `/files/${html.id}`, { headers: { range: "bytes=0-6" } });
    expect([part.statusCode, part.body]).toEqual([206, "<script"]);
    expect((await upload(bob, "x.svg", "image/svg+xml", "<svg/>")).statusCode).toBe(400);
  });

  test("Markdown and CSV come in, and go out as a zip", async () => {
    const { ids } = await ada.api.pages.import.mutate({
      files: [
        { name: "guide.md", content: "# The guide\n\nHello **world**" },
        { name: "people.csv", content: "Name,Age,Joined\nAnn,31,2026-01-02\nBen,28,2026-03-04\n" },
      ],
    });
    const people = await ada.api.databases.get.query({ id: ids[1]! });
    expect(people.properties.map((p) => p.type)).toEqual(["number", "date"]);
    expect(people.rows.map((r) => r.title)).toEqual(["Ann", "Ben"]);
    await ada.api.pages.move.mutate({ id: ids[1]!, parentId: ids[0]! });
    const response = await ada.request("GET", `/export/${ids[0]}`);
    const archive = unzipSync(new Uint8Array(response.rawPayload));
    expect(strFromU8(archive["The guide.md"]!)).toBe("# The guide\n\nHello **world**\n");
    expect(strFromU8(archive["The guide/people.csv"]!)).toBe("Name,Age,Joined\r\nAnn,31,2026-01-02\r\nBen,28,2026-03-04\r\n");
    expect(Object.keys(archive)).toContain("The guide/people/Ann.md");
  });
});
