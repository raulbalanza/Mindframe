import { afterAll, beforeAll, describe, expect, test } from "vitest";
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

const OFF = "turned off";
const sectionOf = async (who: Pick<Person, "api">, id: string) => (await who.api.pages.tree.query()).find((page) => page.id === id)?.section;

test("it is on at first, and only administrators can change it", async () => {
  expect((await bob.api.auth.status.query()).workspace?.privateSpace).toBe(true);
  await expect(bob.api.members.updateWorkspace.mutate({ privateSpace: false })).rejects.toThrow();
  await expect(bob.api.members.updateWorkspace.mutate({ favoriteSubpages: false })).rejects.toThrow();
  const { id } = await bob.api.pages.create.mutate({ title: "Mine" });
  expect(await sectionOf(bob, id)).toBe("private");
});

describe("when it is off", () => {
  let diary: string;
  let entry: string;
  let shared: string;
  beforeAll(async () => {
    diary = (await bob.api.pages.create.mutate({ title: "Diary" })).id;
    entry = (await bob.api.pages.create.mutate({ title: "Entry", parentId: diary })).id;
    shared = (await ada.api.pages.create.mutate({ title: "For Gil", section: "workspace" })).id;
    const guest = (await gil.api.auth.status.query()).user!.id;
    await ada.api.sharing.grant.mutate({ id: shared, userIds: [guest], level: "edit" });
    await ada.api.members.updateWorkspace.mutate({ privateSpace: false });
  });

  test("private pages from before stay, for their owner only", async () => {
    expect(await sectionOf(bob, diary)).toBe("private");
    expect(await sectionOf(ada, diary)).toBeUndefined();
    await bob.api.pages.update.mutate({ id: diary, title: "Old diary" });
    await bob.api.pages.create.mutate({ title: "Another entry", parentId: diary });
    await bob.api.pages.move.mutate({ id: diary, parentId: null, section: "private", afterId: null });
    await bob.api.sharing.setAccess.mutate({ id: diary, access: "private" });
    await bob.api.pages.trash.mutate({ id: diary });
    await bob.api.pages.restore.mutate({ id: diary });
    expect(await sectionOf(bob, diary)).toBe("private");
  });

  test("new pages and imports go to the workspace", async () => {
    const { id } = await bob.api.pages.create.mutate({ title: "Plan" });
    expect(await sectionOf(ada, id)).toBe("workspace");
    await expect(bob.api.pages.create.mutate({ title: "Hidden", section: "private" })).rejects.toThrow(OFF);
    await bob.api.pages.import.mutate({ files: [{ name: "a.md", content: "# From a file" }, { name: "b.csv", content: "Name\nx" }] });
    const tree = await ada.api.pages.tree.query();
    expect(tree.find((page) => page.title === "From a file")?.section).toBe("workspace");
    expect(tree.find((page) => page.title === "b")?.section).toBe("workspace");
    await expect(bob.api.pages.import.mutate({ section: "private", files: [{ name: "a.md", content: "x" }] })).rejects.toThrow(OFF);
  });

  test("no page can become private at the top level", async () => {
    const { id } = await bob.api.pages.create.mutate({ title: "Open" });
    await expect(bob.api.pages.move.mutate({ id, parentId: null, section: "private" })).rejects.toThrow(OFF);
    await expect(bob.api.sharing.setAccess.mutate({ id, access: "private" })).rejects.toThrow(OFF);
    await expect(bob.api.pages.move.mutate({ id: entry, parentId: null })).rejects.toThrow(OFF);
    await expect(bob.api.pages.move.mutate({ id: entry, parentId: null, section: "private" })).rejects.toThrow(OFF);
    await expect(bob.api.pages.duplicate.mutate({ id: diary })).rejects.toThrow(OFF);
    expect(await sectionOf(ada, id)).toBe("workspace");
  });

  test("a page inside another one can still be limited to some people", async () => {
    const { id } = await bob.api.pages.create.mutate({ title: "Team", section: "workspace" });
    const inside = (await bob.api.pages.create.mutate({ title: "Just us", parentId: id })).id;
    await bob.api.sharing.setAccess.mutate({ id: inside, access: "private" });
    expect(await sectionOf(ada, inside)).toBeUndefined();
    // Taking it out would make it a private page at the top level.
    await expect(bob.api.pages.move.mutate({ id: inside, parentId: null })).rejects.toThrow(OFF);
  });

  test("guests add pages where they were invited, and nowhere else", async () => {
    await expect(gil.api.pages.create.mutate({ title: "Loose" })).rejects.toThrow("shared with you");
    await expect(gil.api.pages.import.mutate({ files: [{ name: "a.md", content: "x" }] })).rejects.toThrow("shared with you");
    const { id } = await gil.api.pages.create.mutate({ title: "Inside", parentId: shared });
    expect((await gil.api.pages.tree.query()).find((page) => page.id === id)?.parentId).toBe(shared);
  });

  test("an owner can open an old private page to the workspace", async () => {
    await bob.api.pages.move.mutate({ id: diary, parentId: null, section: "workspace" });
    expect(await sectionOf(ada, diary)).toBe("workspace");
  });

  test("turned on again, new pages are private again", async () => {
    await ada.api.members.updateWorkspace.mutate({ privateSpace: true });
    const { id } = await bob.api.pages.create.mutate({ title: "Back" });
    expect(await sectionOf(bob, id)).toBe("private");
  });
});

test("the color scheme is for administrators to choose, and for everybody to see", async () => {
  const chosen = async (who: Pick<typeof ada, "api">) => (await who.api.auth.status.query()).workspace?.colorScheme;
  expect(await chosen(bob)).toBe("pine");
  await expect(bob.api.members.updateWorkspace.mutate({ colorScheme: "lake" })).rejects.toThrow();
  await expect(ada.api.members.updateWorkspace.mutate({ colorScheme: "neon" as "lake" })).rejects.toThrow();
  await ada.api.members.updateWorkspace.mutate({ colorScheme: "lake" });
  expect(await chosen(bob)).toBe("lake");
});
