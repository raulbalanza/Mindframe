import { readFileSync } from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { walk, type JsonNode } from "../shared/editor/json.ts";
import { toMarkdown } from "../shared/editor/markdown.ts";
import { startServer, type TestServer } from "./harness.ts";

/** Made by Outline 1.14.1. Its video was taken out, so that one attachment is missing. */
const EXPORT = readFileSync(new URL("./fixtures/outline-export.zip", import.meta.url));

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

const send = (who: Person, zip: Uint8Array, choice?: string, section?: string) =>
  who.request("POST", `/import/outline?${new URLSearchParams({ ...(choice && { private: choice }), ...(section && { section }) })}`, {
    headers: { "content-type": "multipart/form-data; boundary=XX" },
    body: Buffer.concat([Buffer.from('--XX\r\nContent-Disposition: form-data; name="file"; filename="export.zip"\r\nContent-Type: application/zip\r\n\r\n'), zip, Buffer.from("\r\n--XX--\r\n")]),
  });
const finish = async () => {
  for (;;) {
    const status = await ada.api.imports.status.query();
    if (status.state !== "running") return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const bring = async (zip: Uint8Array, choice?: string, section?: string) => {
  const response = await send(ada, zip, choice, section);
  expect([response.statusCode, response.body]).toEqual([202, "{}"]);
  const status = await finish();
  if (status.state !== "done") throw new Error(JSON.stringify(status));
  return status.result;
};
const find = (node: JsonNode, type: string) => {
  const found: JsonNode[] = [];
  walk(node, (child) => void (child.type === type && found.push(child)));
  return found;
};
const collection = (name: string, documents: Record<string, object>, more: object = {}) =>
  strToU8(JSON.stringify({ collection: { id: name, name, permission: "read_write", ...more }, documents, attachments: {} }));

describe("a real export", () => {
  let result: Awaited<ReturnType<typeof bring>>;
  let tree: Awaited<ReturnType<Person["api"]["pages"]["tree"]["query"]>>;
  const page = (title: string) => tree.find((entry) => entry.title === title)!;
  beforeAll(async () => {
    result = await bring(EXPORT);
    tree = await ada.api.pages.tree.query();
  });

  test("collections and documents keep their order, nesting, icons, dates and authors", async () => {
    expect(result.collections.map(({ title, icon, pages, private: hidden }) => [title, icon, pages, hidden])).toEqual([
      ["Board / secret", null, 1, true],
      ["Policies", "🛡️", 1, false],
      ["Handbook", "📘", 4, false],
    ]);
    expect(page("Hotels").parentId).toBe(page("Travel policy").id);
    expect(page("Breakfast").parentId).toBe(page("Hotels").id);
    expect(page("Kitchen sink").icon).toBe("🚀");
    const travel = await ada.api.pages.get.query({ id: page("Travel policy").id });
    expect(new Date(travel.createdAt).toISOString()).toBe("2022-02-03T04:05:06.000Z");
    expect(new Date(travel.updatedAt).toISOString()).toBe("2022-03-04T05:06:07.000Z");
    expect(travel.createdBy).toBe(bob.id);
    expect(travel.backlinks.map((link) => link.title)).toContain("Kitchen sink");
    expect((await ada.api.pages.get.query({ id: page("Hand made").id })).fullWidth).toBe(true);
    expect(toMarkdown(await s.app.docs.read(page("Handbook").id))).toContain("Welcome to the **handbook**.");
    expect(find(await s.app.docs.read(page("Handbook").id), "subpage")).toHaveLength(2);
  });

  test("access carries over", async () => {
    const seen = await bob.api.pages.tree.query();
    const titles = seen.map((entry) => entry.title);
    expect(titles).toContain("Handbook");
    expect(titles).not.toContain("Board / secret");
    expect(titles).not.toContain("Salaries");
    expect((await bob.api.pages.get.query({ id: page("Hand made").id })).level).toBe("view");
    expect((await bob.api.pages.get.query({ id: page("Travel policy").id })).level).toBe("edit");
    expect(await bob.api.imports.status.query().catch((error: Error) => error.message)).toContain("administrators");
  });

  test("text, formatting and links", async () => {
    const body = await s.app.docs.read(page("Kitchen sink").id);
    const markdown = toMarkdown(body, { pageLink: (id) => ({ title: tree.find((entry) => entry.id === id)!.title, href: "PAGE" }) });
    expect(markdown).toContain("Some **bold**, *italic*, ~~gone~~, <u>under</u>, `code` and marked text with a [web link](https://example.com/a?b=1) and 🚀 emoji.");
    expect(markdown).toContain("Ask @Bob or @Zoe Gone about [Travel policy](PAGE) in [Policies](PAGE).");
    expect(markdown).toContain(`See [Travel policy](PAGE) and [the rules on hotels](/p/${page("Hotels").id}).`);
    expect(markdown).toContain("### Deep heading");
    expect(markdown).toContain("- one\n\n  - nested\n- two".replace("\n\n", "\n"));
    expect(markdown).toContain("3. three\n4. four");
    expect(markdown).toMatch(/- \[x\] done\n- \[ \] open/);
    expect(markdown).toContain("> ⚠️ Mind the **gap**");
    expect(markdown).toContain("<summary>Hidden text</summary>");
    expect(markdown).toContain("```typescript\nconst a: number = 1;\n```");
    expect(markdown).toContain("$$\ne = mc^2\n$$");
    expect(markdown).toContain("Inline $x^2$ math.");
    expect(markdown).toContain("| **Food** | 200 |");
    const [bobMention] = find(body, "mention");
    // No key, so later edits do not notify Bob about something said long ago.
    expect(bobMention!.attrs).toMatchObject({ kind: "user", target: bob.id });
    expect(bobMention!.attrs!.key ?? null).toBeNull();
  });

  test("what only Outline's own editor makes", async () => {
    const body = await s.app.docs.read(page("Hand made").id);
    const marks = find(body, "text").flatMap((node) => node.marks ?? []);
    expect(marks).toContainEqual({ type: "ink", attrs: { color: "rose" } });
    expect(marks).toContainEqual({ type: "wash", attrs: { color: "moss" } });
    expect(marks.map((mark) => mark.type)).not.toContain("comment");
    expect(find(body, "embed")[0]!.attrs!.url).toBe("https://vimeo.com/123");
    expect(find(body, "tableHeader")[0]!.attrs).toMatchObject({ colspan: 2, align: "center" });
    expect(find(body, "tableCell")[0]!.attrs).toMatchObject({ colwidth: [120], align: "right" });
    expect(find(body, "orderedList")[0]!.attrs!.type).toBe("a");
    expect(find(body, "mention")[0]!.attrs).toMatchObject({ kind: "date", target: "2026-11-05" });
    expect(toMarkdown(body)).toContain("[Fix it](https://github.com/a/b/issues/1)");
    expect(toMarkdown(body)).toContain("👍");
  });

  test("attachments open on every page that uses them, for whoever may see that page", async () => {
    const ids = [];
    for (const title of ["Kitchen sink", "Hand made"]) {
      const body = await s.app.docs.read(page(title).id);
      const image = find(body, "imageBlock").find((node) => node.attrs!.fileid)!.attrs!.fileid as string;
      const pdf = find(body, "fileBlock")[0] ?? find(body, "text").find((node) => node.marks?.some((mark) => String(mark.attrs?.href).startsWith("/files/")));
      expect(pdf).toBeTruthy();
      const response = await bob.request("GET", `/files/${image}`);
      expect([response.statusCode, response.headers["content-type"], response.rawPayload.length]).toEqual([200, "image/png", 78]);
      ids.push(image);
    }
    expect(ids[0]).not.toBe(ids[1]);
    // Both share what is stored, so deleting one page must not take the file from the other.
    await ada.api.pages.trash.mutate({ id: page("Kitchen sink").id });
    await ada.api.pages.destroy.mutate({ id: page("Kitchen sink").id });
    expect((await bob.request("GET", `/files/${ids[1]}`)).statusCode).toBe(200);
  });

  test("the result says what is missing", () => {
    const notes = result.notes.join("\n");
    expect(notes).toMatch(/2 attachments are missing from the backup: demo\.mp4, a file.*“Hand made”/);
    expect(notes).toMatch(/no account here.*Zoe Gone/);
    expect(notes).toMatch(/Mentions of these people became plain text: Zoe Gone/);
    expect(notes).toMatch(/1 emoji uploaded to Outline/);
  });
});

test("a second import adds copies and leaves the first alone", async () => {
  const before = (await ada.api.pages.tree.query()).length;
  const again = await bring(EXPORT);
  expect((await ada.api.pages.tree.query()).length).toBe(before + again.pages);
});

test("a backup packed again into a folder", async () => {
  const inside = Object.fromEntries(Object.entries(unzipSync(EXPORT)).map(([name, content]) => [`export/${name}`, content]));
  expect((await bring(zipSync(inside))).files).toBe(4);
});

test("odd content does not stop the import", async () => {
  const doc = (content: unknown[]) => ({ type: "doc", content });
  const text = (value: string, marks?: object[]) => ({ type: "text", text: value, marks });
  const result = await bring(
    zipSync({
      "Odd.json": collection(
        "Odd",
        {
          a: { id: "a", title: "Unknown", data: doc([{ type: "hologram", content: [{ type: "paragraph", content: [text("still here")] }] }, { type: "list_item" }, { type: "table", content: [{ type: "tr" }] }]) },
          b: { id: "b", title: "Unsafe", data: doc([{ type: "paragraph", content: [text("click", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])] }, { type: "embed", attrs: { href: "javascript:alert(1)" } }]) },
          c: { id: "c", title: "No body", createdAt: "nonsense" },
          loop1: { id: "loop1", title: "Loop 1", parentDocumentId: "loop2", data: doc([]) },
          loop2: { id: "loop2", title: "Loop 2", parentDocumentId: "loop1", data: doc([]) },
        },
        { documentStructure: [{ id: "a", children: [{ id: "gone", children: [{ id: "b" }] }, { id: "a" }] }] },
      ),
    }),
  );
  expect(result.collections[0]!.pages).toBe(5);
  const tree = await ada.api.pages.tree.query();
  const page = (title: string) => tree.find((entry) => entry.title === title)!;
  expect(toMarkdown(await s.app.docs.read(page("Unknown").id))).toContain("still here");
  expect(page("Unsafe").parentId).toBe(page("Unknown").id);
  expect(JSON.stringify(await s.app.docs.read(page("Unsafe").id))).not.toContain("javascript");
  expect(result.notes.join()).toContain("hologram");
});

test("other files are turned away with a reason", async () => {
  const count = (await ada.api.pages.tree.query()).length;
  const message = async (zip: Uint8Array) => {
    const response = await send(ada, zip);
    expect(response.statusCode).toBe(400);
    return (response.json() as { message: string }).message;
  };
  expect(await message(strToU8("hello"))).toContain("not a zip file");
  expect(await message(zipSync({ "Handbook/Travel.md": strToU8("# Hi") }))).toContain("choose JSON");
  expect(await message(zipSync({ "metadata.json": strToU8("{}") }))).toContain("no collections");
  expect(await message(zipSync({ "x.json": strToU8("{") }))).toContain("cannot be read");
  expect(await message(zipSync({ "x.json": strToU8('{"a":1}') }))).toContain("does not look like");
  expect((await send(bob, EXPORT)).statusCode).toBe(403);
  expect((await ada.api.pages.tree.query()).length).toBe(count);
});

describe("private collections", () => {
  const link = (id: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "mention", attrs: { type: "document", modelId: id, label: "Pay table" } }] }] });
  const doc = (id: string, title: string, data: object) => ({ [id]: { id, title, data, createdById: "", createdByName: "", createdByEmail: "" } });
  const [open, secret] = ["0b1f7a52-3c1e-4a55-9a0e-3f0f2f6f1a01", "0b1f7a52-3c1e-4a55-9a0e-3f0f2f6f1a02"];
  const backup = zipSync({
    "metadata.json": strToU8(JSON.stringify({ exportVersion: 1, version: "1.14.1" })),
    "Open.json": collection("Open shelf", doc(open, "Pointer", link(secret))),
    "Closed.json": collection("Closed shelf", doc(secret, "Pay table", { type: "doc", content: [{ type: "paragraph" }] }), { permission: null }),
  });
  const titles = async (who: Person) => (await who.api.pages.tree.query()).map((entry) => entry.title);

  test("stay private unless something else is chosen", async () => {
    for (const choice of [undefined, "private"]) {
      expect((await bring(backup, choice)).collections.find((entry) => entry.title === "Closed shelf")?.private).toBe(true);
      expect(await titles(bob)).not.toContain("Closed shelf");
    }
    expect((await send(ada, backup, "everyone")).statusCode).toBe(400);
  });

  test("can be left out, and the result says so", async () => {
    const before = await titles(ada);
    const result = await bring(backup, "skip");
    expect(result.collections.map((entry) => entry.title)).toEqual(["Open shelf"]);
    expect(result.notes.join("\n")).toContain("1 private collection was left out, as you chose: “Closed shelf”.");
    expect(result.notes.join("\n")).toMatch(/1 link leads to something that was left out.*“Pointer”/);
    expect((await titles(ada)).length).toBe(before.length + 2);
  });

  test("can be opened to the workspace", async () => {
    const result = await bring(backup, "workspace");
    const shelf = result.collections.find((entry) => entry.title === "Closed shelf")!;
    expect(shelf.private).toBe(false);
    expect(await titles(bob)).toEqual(expect.arrayContaining(["Closed shelf", "Pay table"]));
    expect((await bob.api.pages.get.query({ id: shelf.id })).level).toBe("edit");
  });

  test("go to the chosen section, or stay out of sight in the private one", async () => {
    const { id } = await ada.api.sections.create.mutate({ name: "From before" });
    const placeOf = async (who: Person, page: string) => {
      const found = (await who.api.pages.tree.query()).find((entry) => entry.id === page);
      return found && (found.sectionId ?? found.section);
    };
    const named = (result: Awaited<ReturnType<typeof bring>>, title: string) => result.collections.find((entry) => entry.title === title)!.id;

    const open = await bring(backup, "private", id);
    expect([await placeOf(ada, named(open, "Open shelf")), await placeOf(bob, named(open, "Open shelf"))]).toEqual([id, id]);
    expect([await placeOf(ada, named(open, "Closed shelf")), await placeOf(bob, named(open, "Closed shelf"))]).toEqual(["private", undefined]);
    expect(await placeOf(bob, named(await bring(backup, "workspace", id), "Closed shelf"))).toBe(id);

    const hidden = await bring(backup, "private", "private");
    expect(hidden.collections.map((entry) => entry.private)).toEqual([true, true]);
    expect([await placeOf(ada, named(hidden, "Open shelf")), await placeOf(bob, named(hidden, "Open shelf"))]).toEqual(["private", undefined]);

    expect((await send(ada, backup, "workspace", "private")).statusCode).toBe(400);
    const gone = await send(ada, backup, "private", crypto.randomUUID());
    expect([gone.statusCode, gone.body]).toEqual([400, expect.stringContaining("no longer exists")]);
  });

  test("have no private place when private pages are turned off", async () => {
    await ada.api.members.updateWorkspace.mutate({ privateSpace: false });
    try {
      const refused = await send(ada, backup, "private");
      expect([refused.statusCode, refused.body]).toEqual([400, expect.stringContaining("turned off")]);
      expect((await bring(backup)).collections.map((entry) => entry.title)).toEqual(["Open shelf"]);
    } finally {
      await ada.api.members.updateWorkspace.mutate({ privateSpace: true });
    }
  });
});

test("nothing is added when saving fails halfway", async () => {
  const count = (await ada.api.pages.tree.query()).length;
  const { storage } = s.app;
  const { write, remove } = storage;
  const written: string[] = [];
  const removed: string[] = [];
  let calls = 0;
  storage.write = async (source) => {
    if (++calls === 2) throw new Error("The disk is full");
    const saved = await write.call(storage, source);
    written.push(saved.key);
    return saved;
  };
  storage.remove = async (key) => {
    removed.push(key);
    await remove.call(storage, key);
  };
  try {
    expect((await send(ada, EXPORT)).statusCode).toBe(202);
    expect((await finish()).state).toBe("failed");
  } finally {
    Object.assign(storage, { write, remove });
  }
  expect(written).toHaveLength(1);
  expect(removed).toEqual(written);
  expect((await ada.api.pages.tree.query()).length).toBe(count);
});
