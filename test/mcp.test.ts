import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { JsonNode } from "../shared/editor/json.ts";
import { ORIGIN, startServer, type TestServer } from "./harness.ts";

let s: TestServer;
type Person = Awaited<ReturnType<TestServer["join"]>>;
let ada: TestServer["admin"];
let bob: Person;
let cleo: Person;
/** Belongs to Bob, a member. */
let key: string;
let app: Client;
let open: string;
let readable: string;
let closed: string;

const connect = async (token: string) => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (url, init) => {
        const response = await s.browser().request(init?.method ?? "GET", String(url), { headers: { origin: ORIGIN, ...Object.fromEntries(new Headers(init?.headers)) }, body: init?.body as string | undefined });
        return new Response([202, 204].includes(response.statusCode) ? null : response.body, { status: response.statusCode, headers: { "content-type": String(response.headers["content-type"] ?? "") } });
      },
    }),
  );
  return client;
};
const raw = async (name: string, input: object = {}) => {
  const result = await app.callTool({ name, arguments: input as Record<string, unknown> });
  return { failed: Boolean(result.isError), texts: (result.content as { text: string }[]).map((part) => part.text) };
};
/** What a tool returns: the data, and the text of a page after it. */
const call = async (name: string, input: object = {}) => {
  const { failed, texts } = await raw(name, input);
  if (failed) throw new Error(texts[0]);
  return { ...JSON.parse(texts[0]!), text: texts[1] };
};
const refused = async (name: string, input: object) => {
  const { failed, texts } = await raw(name, input);
  expect(failed).toBe(true);
  return texts[0]!;
};
const make = async (title: string, place: { section?: string; parentId?: string }, who: Pick<Person, "api"> = ada) => (await who.api.pages.create.mutate({ title, ...place })).id;
const actor = async () => ({ id: (await ada.api.auth.status.query()).user!.id, role: "admin" as const });
const titles = (result: { pages: { title: string }[] }) => result.pages.map((page) => page.title);
const text = (value: string, marks?: JsonNode["marks"]): JsonNode => ({ type: "text", text: value, ...(marks ? { marks } : {}) });

beforeAll(async () => {
  s = await startServer();
  await s.setup();
  ada = s.admin;
  bob = await s.join("Bob");
  cleo = await s.join("Cleo");
  closed = (await ada.api.sections.list.query())[0]!.id;
  open = (await ada.api.sections.create.mutate({ name: "Open" })).id;
  readable = (await ada.api.sections.create.mutate({ name: "Library" })).id;
  await ada.api.mcp.setEnabled.mutate({ on: true });
  key = (await bob.api.mcp.createKey.mutate({ name: "Laptop" })).key;
  await ada.api.mcp.setAccess.mutate({ id: open, access: "write" });
  await ada.api.mcp.setAccess.mutate({ id: readable, access: "read" });
  app = await connect(key);
});
beforeEach(async () => {
  await ada.api.mcp.setAccess.mutate({ id: open, access: "write" });
});
afterAll(() => s.stop());

describe("connecting", () => {
  test("takes the key, and nothing but the key", async () => {
    const post = (headers: Record<string, string>) => s.browser().request("POST", "/mcp", { headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } }) });
    for (const headers of [{}, { authorization: "Bearer mf_wrong" }, { authorization: key }, { cookie: ada.cookie() }] as Record<string, string>[]) {
      const response = await post(headers);
      expect([response.statusCode, response.headers["www-authenticate"]]).toEqual([401, expect.stringContaining("Bearer")]);
    }
    // An app that speaks the protocol of 2025.
    const old = await post({ authorization: `Bearer ${key}` });
    expect(old.statusCode).toBe(200);
    expect(old.body).toContain("mindframe");
    // A website in somebody's browser.
    expect((await post({ authorization: `Bearer ${key}`, origin: "https://evil.example" })).statusCode).toBe(403);
  });

  test("administrators turn it on, and everybody has keys of their own that are shown once", async () => {
    await expect(bob.api.mcp.settings.query()).rejects.toThrow("administrators");
    await expect(bob.api.mcp.setEnabled.mutate({ on: false })).rejects.toThrow("administrators");
    await expect(bob.api.mcp.setAccess.mutate({ id: closed, access: "write" })).rejects.toThrow("administrators");
    const settings = await ada.api.mcp.settings.query();
    expect(settings).toMatchObject({ url: `${ORIGIN}/mcp`, on: true, sections: [{ id: closed, access: "none" }, { id: open, access: "write" }, { id: readable, access: "read" }] });
    const mine = await bob.api.mcp.keys.query();
    expect(mine).toMatchObject({ on: true, sections: [{ name: "Open", access: "write" }, { name: "Library", access: "read" }], keys: [{ name: "Laptop", privateAccess: "none", lastUsedAt: expect.any(String) }] });
    expect(JSON.stringify([settings, mine])).not.toMatch(/mf_|[0-9a-f]{64}/i);
    // Not even administrators see or change those of others.
    expect((await ada.api.mcp.keys.query()).keys).toEqual([]);
    const { id } = mine.keys[0]!;
    await expect(ada.api.mcp.updateKey.mutate({ id, privateAccess: "write" })).rejects.toThrow("does not exist");
    await ada.api.mcp.removeKey.mutate({ id });
    expect((await call("list_sections")).acting_for).toBe("Bob");
    expect(JSON.stringify([await bob.api.auth.status.query(), await bob.api.sections.list.query()])).not.toMatch(/mcp/i);
  });

  test("stops at once when the key is deleted, the person deactivated or the server turned off", async () => {
    const other = await startServer();
    try {
      await other.setup();
      const ask = async (token: string) => (await other.browser().request("POST", "/mcp", { headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).statusCode;
      expect(await ask("")).toBe(401);
      await expect(other.admin.api.mcp.createKey.mutate({ name: "Early" })).rejects.toThrow("turned off");
      await other.admin.api.mcp.setEnabled.mutate({ on: true });
      const dan = await other.join("Dan");
      const [first, second, his] = [await other.admin.api.mcp.createKey.mutate({ name: "One" }), await other.admin.api.mcp.createKey.mutate({ name: "Two" }), await dan.api.mcp.createKey.mutate({ name: "Dan" })];
      const all = async () => [await ask(first.key), await ask(second.key), await ask(his.key)];
      expect(await all()).toEqual([200, 200, 200]);
      await other.admin.api.mcp.removeKey.mutate({ id: first.id });
      expect(await all()).toEqual([401, 200, 200]);
      await other.admin.api.members.update.mutate({ id: dan.id, deactivated: true });
      expect(await all()).toEqual([401, 200, 401]);
      await other.admin.api.mcp.setEnabled.mutate({ on: false });
      expect(await all()).toEqual([401, 401, 401]);
      await other.admin.api.mcp.setEnabled.mutate({ on: true });
      expect(await all()).toEqual([401, 200, 401]);
    } finally {
      await other.stop();
    }
  });

  test("offers to write only when some section allows it", async () => {
    const names = async () => (await app.listTools()).tools.map((tool) => tool.name);
    expect(await names()).toContain("create_page");
    await ada.api.mcp.setAccess.mutate({ id: open, access: "read" });
    expect(await names()).toEqual(["list_sections", "list_pages", "search", "read_page", "read_database"]);
    await expect(call("create_page", { title: "x", section: open })).rejects.toThrow();
  });
});

describe("what apps can reach", () => {
  test("sections that were opened for them", async () => {
    expect((await call("list_sections")).sections).toEqual([{ id: open, name: "Open", access: "write" }, { id: readable, name: "Library", access: "read" }]);
    expect(await refused("list_pages", { section: closed })).toContain("does not exist");
    const hidden = await make("Zebra plans", { section: closed });
    const inside = await make("Zebra stripes", { parentId: hidden });
    const seen = await make("Zebra facts", { section: readable });
    for (const id of [hidden, inside]) expect(await refused("read_page", { id })).toContain("does not exist");
    expect(titles(await call("search", { query: "zebra" }))).toEqual(["Zebra facts"]);
    expect(await call("read_page", { id: seen })).toMatchObject({ title: "Zebra facts", access: "read", path: ["Library"], url: `${ORIGIN}/p/${seen}` });
    for (const [tool, input] of [["update_page", { title: "x" }], ["append_text", { content: "x" }], ["edit_text", { edits: [{ old_text: "a", new_text: "b" }] }], ["trash_page", {}], ["move_page", { section: open }]] as const) {
      expect(await refused(tool, { id: seen, ...input })).toContain("can only be read");
      expect(await refused(tool, { id: hidden, ...input })).toContain("does not exist");
    }
    expect(await refused("create_page", { title: "x", section: readable })).toContain("can only be read");
    expect(await refused("create_page", { title: "x", section: closed })).toContain("does not exist");
    expect(await refused("create_page", { title: "x", parent: seen })).toContain("can only be read");
    const mine = await make("Movable", { section: open });
    expect(await refused("move_page", { id: mine, parent: hidden })).toContain("does not exist");
    expect(await refused("move_page", { id: mine, section: closed })).toContain("does not exist");
  });

  test("not private, restricted, archived or trashed pages, nor templates", async () => {
    const top = await make("Quokka", { section: open });
    const secret = await make("Quokka salaries", { parentId: top });
    await ada.api.sharing.setAccess.mutate({ id: secret, access: "private" });
    const below = await make("Quokka bonus", { parentId: secret });
    const own = await make("Quokka diary", { section: "private" });
    const away = await make("Quokka old", { parentId: top });
    await ada.api.pages.archive.mutate({ id: away });
    const gone = await make("Quokka gone", { parentId: top });
    await ada.api.pages.trash.mutate({ id: gone });
    const template = (await ada.api.pages.saveAsTemplate.mutate({ id: top })).id;
    for (const id of [secret, below, own, away, gone, template]) {
      expect(await refused("read_page", { id })).toContain("does not exist");
      expect(await refused("update_page", { id, title: "x" })).toContain("does not exist");
    }
    expect(titles(await call("search", { query: "quokka" }))).toEqual(["Quokka"]);
    expect((await call("read_page", { id: top })).inside).toEqual([]);
    expect(titles(await call("list_pages", { parent: top }))).toEqual([]);
    // It would take the restricted page along.
    expect(await refused("trash_page", { id: top })).toContain("may not change");
  });

  test("exactly what their owner can, when a page is restricted", async () => {
    const top = await make("Numbat", { section: open });
    const id = await make("Numbat salaries", { parentId: top });
    const child = await make("Numbat bonus", { parentId: id });
    await ada.api.sharing.setAccess.mutate({ id, access: "private" });
    expect(titles(await call("list_pages", { parent: top }))).toEqual([]);
    await ada.api.sharing.grant.mutate({ id: id, userIds: [bob.id], level: "view" });
    expect(titles(await call("list_pages", { parent: top }))).toEqual(["Numbat salaries"]);
    expect(await call("read_page", { id: child })).toMatchObject({ access: "read", path: ["Open", "Numbat", "Numbat salaries"] });
    expect(await refused("append_text", { id, content: "x" })).toContain("can only be read");
    await ada.api.sharing.grant.mutate({ id: id, userIds: [bob.id], level: "full" });
    await call("append_text", { id: child, content: "More" });
    // Out of the restricted page, everybody could read it.
    expect(await refused("move_page", { id: child, parent: top })).toContain("changes who can see it");
    expect(await refused("move_page", { id, section: open })).toContain("changes who can see it");
    // Inside another page it stays restricted.
    await call("move_page", { id, parent: await make("Numbat two", { section: open }) });
    await expect(cleo.api.pages.get.query({ id })).rejects.toThrow("does not exist");
    // The section still has the last word.
    await ada.api.mcp.setAccess.mutate({ id: open, access: "none" });
    expect(await refused("read_page", { id })).toContain("does not exist");
  });

  test("private pages only with a key that allows it", async () => {
    const own = await make("Echidna diary", { section: "private" }, bob);
    const foreign = await make("Echidna draft", { section: "private" });
    const strange = await make("Echidna secret", { section: "private" });
    await ada.api.sharing.grant.mutate({ id: foreign, userIds: [bob.id], level: "edit" });
    const { id: keyId } = (await bob.api.mcp.keys.query()).keys[0]!;
    for (const id of [own, foreign, strange]) expect(await refused("read_page", { id })).toContain("does not exist");
    expect(await refused("list_pages", { section: "private" })).toContain("does not exist");
    expect(await refused("create_page", { title: "x", section: "private" })).toContain("does not exist");
    try {
      await bob.api.mcp.updateKey.mutate({ id: keyId, privateAccess: "read" });
      expect((await call("list_sections")).sections.map((section: { id: string }) => section.id)).toEqual([open, readable, "private", "shared"]);
      expect(titles(await call("list_pages", { section: "private" }))).toContain("Echidna diary");
      expect(titles(await call("list_pages", { section: "shared" }))).toEqual(["Echidna draft"]);
      expect(titles(await call("search", { query: "echidna" })).sort()).toEqual(["Echidna diary", "Echidna draft"]);
      expect((await call("read_page", { id: own })).path).toEqual(["Private"]);
      expect((await call("read_page", { id: foreign })).path).toEqual(["Shared with me"]);
      expect(await refused("append_text", { id: own, content: "x" })).toContain("can only be read");
      expect(await refused("create_page", { title: "x", section: "private" })).toContain("can only be read");

      await bob.api.mcp.updateKey.mutate({ id: keyId, privateAccess: "write" });
      await call("append_text", { id: foreign, content: "From Bob" });
      const made = await call("create_page", { title: "Echidna notes", section: "private" });
      await call("move_page", { id: made.id, parent: own });
      expect((await bob.api.pages.get.query({ id: made.id })).createdBy).toBe(bob.id);
      await expect(ada.api.pages.get.query({ id: made.id })).rejects.toThrow("does not exist");
      // Nothing becomes public by accident, nor somebody else's.
      for (const place of [{ section: open }, { parent: await make("Echidna open", { section: open }) }, { parent: foreign }]) expect(await refused("move_page", { id: own, ...place })).toContain("changes who can see it");
      expect(await refused("read_page", { id: strange })).toContain("does not exist");
    } finally {
      await bob.api.mcp.updateKey.mutate({ id: keyId, privateAccess: "none" });
    }
  });

  test("guests get only what was shared with them", async () => {
    const guest = await s.join("Gus", "guest");
    const shared = await make("Kiwi", { section: open });
    const other = await make("Kiwi two", { section: open });
    const outside = await make("Kiwi three", { section: closed });
    for (const pageId of [shared, outside]) await ada.api.sharing.grant.mutate({ id: pageId, userIds: [guest.id], level: "edit" });
    const { key: theirs } = await guest.api.mcp.createKey.mutate({ name: "Phone", privateAccess: "read" });
    const before = app;
    app = await connect(theirs);
    try {
      expect((await call("list_sections")).sections.map((section: { id: string }) => section.id)).toEqual(["private", "shared"]);
      expect(titles(await call("list_pages", { section: "shared" }))).toEqual(["Kiwi"]);
      expect(titles(await call("search", { query: "kiwi" }))).toEqual(["Kiwi"]);
      expect((await call("read_page", { id: shared })).path).toEqual(["Shared with me"]);
      for (const id of [other, outside]) expect(await refused("read_page", { id })).toContain("does not exist");
      expect(await refused("list_pages", { section: open })).toContain("does not exist");
      expect(await refused("create_page", { title: "x", section: open })).toContain("does not exist");
      await call("create_page", { title: "Inside", parent: shared });
    } finally {
      app = before;
    }
  });

  test("not more than members may do, and nothing on locked pages", async () => {
    const id = await make("Rules", { section: open });
    await ada.api.sharing.setAccess.mutate({ id, access: "workspace", workspaceLevel: "view" });
    expect((await call("read_page", { id })).access).toBe("read");
    expect(await refused("append_text", { id, content: "x" })).toContain("can only be read");
    await ada.api.sharing.setAccess.mutate({ id, access: "workspace", workspaceLevel: "full" });
    await ada.api.pages.update.mutate({ id, locked: true });
    for (const [tool, input] of [["append_text", { content: "x" }], ["update_page", { title: "x" }], ["trash_page", {}]] as const) expect(await refused(tool, { id, ...input })).toContain("locked");
  });

  test("titles of linked pages only when they can be opened", async () => {
    const target = await make("Wombat secret", { section: closed });
    const id = await make("Links", { section: open });
    await s.app.docs.replace(id, await actor(), { type: "doc", content: [{ type: "subpage", attrs: { pageid: target } }, { type: "paragraph", content: [text("After")] }] });
    const { text: body } = await call("read_page", { id });
    expect(body).toBe("After\n");
    // The block it could not see survives a rewrite.
    await call("update_page", { id, content: "Something else" });
    expect((await s.app.docs.read(id)).content!.map((node) => node.type)).toEqual(["subpage", "paragraph"]);
  });
});

describe("writing", () => {
  test("make pages, with links that count", async () => {
    const first = await call("create_page", { title: "Guide", section: open, icon: "🧭", content: "# Start\n\nSome **bold** text." });
    const second = await call("create_page", { title: "Details", parent: first.id, content: `See [the guide](${ORIGIN}/p/${first.id}).` });
    expect(await call("read_page", { id: first.id })).toMatchObject({ title: "Guide", icon: "🧭", text: "# Start\n\nSome **bold** text.\n", inside: [{ id: second.id, title: "Details" }] });
    expect(await call("read_page", { id: second.id })).toMatchObject({ path: ["Open", "Guide"], text: `See [Guide](${ORIGIN}/p/${first.id}).\n` });
    const page = await bob.api.pages.get.query({ id: first.id });
    expect(page).toMatchObject({ level: "full", createdBy: bob.id });
    expect(page.backlinks.map((link) => link.id)).toEqual([second.id]);
    expect((await bob.api.pages.tree.query()).find((entry) => entry.id === first.id)?.sectionId).toBe(open);
    expect(await refused("create_page", { title: "x" })).toContain("either a section or a parent");
  });

  test("changing the text leaves the other blocks alone", async () => {
    const id = await make("Rich", { section: open });
    const file = crypto.randomUUID();
    await s.app.docs.replace(id, await actor(), {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1, ink: "plum" }, content: [text("Plan")] },
        { type: "drawing", attrs: { fileid: file, width: 300, caption: "Sketch", text: "boxes" } },
        { type: "tableOfContents" },
        { type: "callout", attrs: { emoji: "🔥", color: "clay" }, content: [{ type: "paragraph", content: [text("Careful")] }] },
        { type: "columns", content: [{ type: "column", content: [{ type: "paragraph", content: [text("Left")] }] }, { type: "column", content: [{ type: "paragraph", content: [text("Right")] }] }] },
        { type: "paragraph", attrs: { wash: "sky" }, content: [text("Tail "), text("blue", [{ type: "ink", attrs: { color: "sky" } }])] },
        { type: "paragraph" },
      ],
    });
    const before = (await s.app.docs.read(id)).content!;
    await call("edit_text", { id, edits: [{ old_text: "Careful", new_text: "Very careful" }, { old_text: "# Plan", new_text: "# The plan" }] });
    const after = (await s.app.docs.read(id)).content!;
    expect(after.map((node) => node.type)).toEqual(before.map((node) => node.type));
    for (const index of [1, 2, 4, 5, 6]) expect(after[index]).toEqual(before[index]);
    expect(after[0]).toMatchObject({ attrs: { ...before[0]!.attrs }, content: [{ text: "The plan" }] });
    expect(after[3]).toMatchObject({ type: "callout", attrs: { emoji: "🔥", color: "clay" }, content: [{ content: [{ text: "Very careful" }] }] });

    // Another order, a new caption, and one block less.
    const { text: body } = await call("read_page", { id });
    const drawing = body.split("\n\n")[1]!;
    expect(drawing).toBe(`![Sketch](${ORIGIN}/files/${file})`);
    await call("update_page", { id, content: `Left\n\nRight\n\n${drawing.replace("Sketch", "Final")}\n\n# The plan\n` });
    const last = (await s.app.docs.read(id)).content!;
    expect(last.filter((node) => node.type !== "paragraph").map((node) => node.type)).toEqual(["columns", "drawing", "heading", "tableOfContents"]);
    expect(last.find((node) => node.type === "drawing")).toMatchObject({ attrs: { fileid: file, width: 300, caption: "Final", text: "boxes" } });
    expect(last.find((node) => node.type === "heading")).toMatchObject({ attrs: { ink: "plum" } });

    expect(await refused("edit_text", { id, edits: [{ old_text: "nowhere to be found", new_text: "x" }] })).toContain("appears nowhere");
    expect((await s.app.docs.read(id)).content).toEqual(last);
  });

  test("keeps what people wrote in the history, and says who did what", async () => {
    const id = await make("History", { section: open });
    await s.app.docs.replace(id, await actor(), { type: "doc", content: [{ type: "paragraph", content: [text("By Ada")] }] });
    const start = (await ada.api.pages.revisions.query({ id })).length;
    for (const line of ["one", "two", "three", "four"]) await call("append_text", { id, content: line });
    expect((await call("read_page", { id })).text).toBe("By Ada\n\none\n\ntwo\n\nthree\n\nfour\n");
    const versions = await ada.api.pages.revisions.query({ id });
    // Many small changes do not push older versions out, and what was saved already is not saved again.
    expect(versions.length - start).toBe(1);
    expect(versions.slice(0, 2).map((version) => [version.mcp, version.authorId])).toEqual([[true, bob.id], [false, (await actor()).id]]);
    expect(JSON.stringify(await ada.api.pages.revision.query({ id, revisionId: versions[1]!.id }))).toContain("By Ada");
    expect((await ada.api.pages.get.query({ id })).updatedBy).toBe(bob.id);
    // Then a person writes again, and that is kept too.
    await s.app.docs.replace(id, await actor(), { type: "doc", content: [{ type: "paragraph", content: [text("Ada again")] }] });
    await call("update_page", { id, content: "Gone" });
    const [, kept] = await ada.api.pages.revisions.query({ id });
    expect(JSON.stringify(await ada.api.pages.revision.query({ id, revisionId: kept!.id }))).toContain("Ada again");
  });

  test("credits what somebody is typing to them, and saves no version for every change while they have the page open", async () => {
    const id = await make("Open page", { section: open });
    const user = await actor();
    const typing = await s.app.docs.hocuspocus.openDirectConnection(id, { user });
    try {
      const type = (words: string) => typing.transact((document) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(words)]);
        document.getXmlFragment("default").insert(0, [paragraph]);
      });
      const start = (await ada.api.pages.revisions.query({ id })).length;
      await type("Not saved yet");
      for (const line of ["one", "two", "three", "four", "five"]) await call("append_text", { id, content: line });
      const versions = await ada.api.pages.revisions.query({ id });
      expect(versions.slice(0, versions.length - start).filter((version) => version.mcp)).toHaveLength(1);
      expect(versions.length - start).toBe(2);
      expect(versions[1]).toMatchObject({ mcp: false, authorId: user.id });
      expect(JSON.stringify(await ada.api.pages.revision.query({ id, revisionId: versions[1]!.id }))).toContain("Not saved yet");
      await type("More");
      await call("update_page", { id, content: "Gone" });
      const [, kept] = await ada.api.pages.revisions.query({ id });
      expect(kept).toMatchObject({ mcp: false, authorId: user.id });
      expect(JSON.stringify(await ada.api.pages.revision.query({ id, revisionId: kept!.id }))).toContain("More");
    } finally {
      await typing.disconnect();
    }
  });

  test("move pages and put them in the trash", async () => {
    const [a, b] = [await call("create_page", { title: "A", section: open }), await call("create_page", { title: "B", section: open })];
    await call("move_page", { id: b.id, parent: a.id });
    expect((await call("read_page", { id: b.id })).path).toEqual(["Open", "A"]);
    expect(await refused("move_page", { id: a.id, parent: b.id })).toContain("inside itself");
    await call("move_page", { id: b.id, section: open });
    expect((await call("read_page", { id: b.id })).path).toEqual(["Open"]);
    await call("move_page", { id: b.id, parent: a.id });
    await call("trash_page", { id: a.id });
    expect(await refused("read_page", { id: b.id })).toContain("does not exist");
    await bob.api.pages.restore.mutate({ id: a.id });
    expect((await call("read_page", { id: b.id })).path).toEqual(["Open", "A"]);
  });
});

test("databases: read, filter, add and change rows by the names of things", async () => {
  const database = (await ada.api.pages.create.mutate({ title: "Tasks", kind: "database", section: open })).id;
  const property = (name: string, type: "number" | "person" | "relation" | "checkbox" | "multi_select" | "created_time", config?: object) => ada.api.databases.addProperty.mutate({ databaseId: database, name, type, config });
  await property("Points", "number");
  await property("Owner", "person");
  await property("Urgent", "checkbox");
  await property("Tags", "multi_select", { options: [{ id: "a", name: "Red", color: "clay" }, { id: "b", name: "Blue", color: "sky" }] });
  const needs = await property("Needs", "relation", { databaseId: null });
  await property("Made", "created_time");
  const elsewhere = await make("Hidden need", { section: closed });

  const one = await call("create_page", { title: "Write", parent: database, content: "How", properties: { status: "in progress", Date: "2026-03-01 to 2026-03-05", points: 3, Owner: ["Bob"], Urgent: true, Tags: "red, Blue" } });
  const two = await call("create_page", { title: "Read", parent: database, properties: { Needs: [one.id] } });
  const read = await call("read_database", { id: database });
  expect(read.properties[0]).toEqual({ name: "Status", type: "status", options: ["Not started", "In progress", "Done"] });
  expect(read.total).toBe(2);
  expect(read.rows[0]).toMatchObject({ title: "Write", properties: { Status: "In progress", Date: "2026-03-01 to 2026-03-05", Points: 3, Owner: "Bob", Urgent: true, Tags: "Red, Blue", Needs: null } });
  expect(read.rows[1]).toMatchObject({ title: "Read", properties: { Status: "Not started", Points: null, Urgent: false, Needs: [{ id: one.id, title: "Write" }] } });
  expect(await call("read_page", { id: one.id })).toMatchObject({ database, properties: { Points: 3 }, text: "How\n" });

  const found = async (where: Record<string, string>) => (await call("read_database", { id: database, where })).rows.map((row: { title: string }) => row.title);
  expect([await found({ status: "in progress" }), await found({ Tags: "blue" }), await found({ Points: "" }), await found({ Urgent: "yes" })]).toEqual([["Write"], ["Write"], ["Read"], ["Write"]]);

  // What the app reads can be sent back.
  const { Made: _, ...same } = read.rows[0].properties;
  await call("update_page", { id: one.id, properties: same });
  await call("update_page", { id: two.id, title: "Read it", properties: { Status: "Done", Owner: "Cleo", Points: "5" } });
  expect((await call("read_database", { id: database })).rows.map((row: { properties: unknown }) => row.properties)).toMatchObject([same, { Status: "Done", Points: 5 }]);
  expect((await cleo.api.notifications.list.query()).map((notice) => [notice.type, notice.actorId])).toEqual([["assigned", bob.id]]);
  await call("update_page", { id: two.id, properties: { Points: null } });
  expect(await found({ Points: "" })).toEqual(["Read it"]);

  // A related page that the app cannot see stays, and is not shown.
  await ada.api.databases.setValue.mutate({ rowId: two.id, propertyId: needs.id, value: [one.id, elsewhere] });
  expect(JSON.stringify(await call("read_database", { id: database }))).not.toContain("Hidden need");
  await call("update_page", { id: two.id, properties: { Needs: [] } });
  const [, row] = (await ada.api.databases.get.query({ id: database })).rows;
  expect(row!.properties[needs.id]).toEqual([elsewhere]);

  const wrong = (properties: object) => refused("update_page", { id: one.id, properties });
  expect(await wrong({ Status: "Later" })).toContain("Not started, In progress, Done");
  expect(await wrong({ Colour: "x" })).toContain("There is no property called “Colour”");
  expect(await wrong({ Owner: "Zoe" })).toContain("nobody called");
  expect(await wrong({ Date: "soon" })).toContain("needs a date");
  expect(await wrong({ Made: "2026-01-01" })).toContain("filled in automatically");
  expect(await wrong({ Needs: [elsewhere] })).toContain("cannot be used");
  expect(await refused("append_text", { id: database, content: "x" })).toContain("database");
  expect(await refused("read_page", { id: database })).toContain("read_database");
});

test("an index page has no text for apps to read or change", async () => {
  const id = await make("Contents", { section: open });
  await make("Chapter", { parentId: id });
  await s.app.docs.replace(id, await actor(), { type: "doc", content: [{ type: "paragraph", content: [text("Old words")] }] });
  await ada.api.pages.setIndex.mutate({ id, isIndex: true });
  const found = await call("read_page", { id });
  expect(found).toMatchObject({ index: true, inside: [{ title: "Chapter" }] });
  expect(found.text.trim()).toBe("");
  expect(await refused("append_text", { id, content: "New words" })).toContain("index page");
  expect(await refused("update_page", { id, content: "New words" })).toContain("index page");
  expect(await refused("edit_text", { id, edits: [{ old_text: "Old", new_text: "New" }] })).toContain("index page");
  await call("update_page", { id, title: "Table of contents" });
  await call("create_page", { parent: id, title: "Next chapter" });
  expect((await call("read_page", { id })).inside).toHaveLength(2);
});
