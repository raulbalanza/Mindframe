import { randomUUID } from "node:crypto";
import type { SelectOption } from "../shared/database.ts";
import { DEFAULT_STATUS_OPTIONS, dayKey } from "../shared/database.ts";
import { fromMarkdown } from "../shared/editor/markdown.ts";
import type { Actor } from "./access.ts";
import type { Db } from "./db/index.ts";
import { writeInitial } from "./docs.ts";
import { createPage, defineDatabase } from "./pages.ts";

const WELCOME = `
Everything in Mindframe is a page. A page can hold text, files and other pages, and a database is a page full of pages.

## Try it here

- [ ] Press \`/\` on an empty line to add a heading, a table, an image and more
- [ ] Hover over a line and drag the handle on its left to move it
- [ ] Select some text to format it, color it or comment on it
- [ ] Type \`@\` to mention a person, link a page or insert a date
- [ ] Press \`⌘K\` or \`Ctrl K\` to find any page

## Who sees what

Pages under **Workspace** are open to every member, and so are those in the sections that administrators add. Pages under **Private** are yours alone until you share them from the button at the top right. A page follows the one it sits in unless you give it its own rules.

<details>
<summary>Markdown works too</summary>

Start a line with \`#\` for a heading, \`-\` for a list, \`[]\` for a to-do, \`>\` for a quote or three backticks for code. You can import Markdown and CSV files from the sidebar, and export any page with everything below it.

</details>
`;

/** The pages a new workspace starts with. */
export async function seedWorkspace(db: Db, admin: Actor, sectionId: string): Promise<void> {
  const welcome = fromMarkdown(WELCOME);
  const page = await createPage(db, admin, { title: "Getting started", icon: "🧭", access: "workspace", sectionId });
  const tasks = await createPage(db, admin, { title: "Tasks", icon: "✅", kind: "database", parentId: page.id });

  const [status, due, owner, area] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const areas: SelectOption[] = [
    { id: "setup", name: "Setup", color: "indigo" },
    { id: "team", name: "Team", color: "ochre" },
    { id: "docs", name: "Docs", color: "plum" },
  ];
  await defineDatabase(
    db,
    tasks.id,
    [
      { id: status, name: "Status", type: "status", config: { options: DEFAULT_STATUS_OPTIONS } },
      { id: due, name: "Due", type: "date" },
      { id: owner, name: "Owner", type: "person" },
      { id: area, name: "Area", type: "multi_select", config: { options: areas } },
    ],
    [
      { name: "All tasks", type: "table" },
      { name: "By status", type: "board", config: { groupBy: status } },
      { name: "Calendar", type: "calendar", config: { dateBy: due } },
    ],
  );
  const inDays = (days: number) => ({ start: dayKey(new Date(Date.now() + days * 86_400_000)) });
  const rows = [
    { title: "Set up the workspace", icon: "🛠️", properties: { [status]: "done", [due]: inDays(0), [owner]: [admin.id], [area]: ["setup"] } },
    { title: "Invite the team", icon: "👋", properties: { [status]: "active", [due]: inDays(1), [owner]: [admin.id], [area]: ["setup", "team"] } },
    { title: "Write down how we work", icon: "📐", properties: { [status]: "todo", [due]: inDays(5), [area]: ["docs", "team"] } },
  ];
  for (const row of rows) await createPage(db, admin, { ...row, parentId: tasks.id });


  welcome.content!.push(
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "A small database" }] },
    {
      type: "paragraph",
      content: [{ type: "text", text: "Each row opens as a page of its own. Switch views to see the same tasks as a board or a calendar." }],
    },
    { type: "databaseBlock", attrs: { pageid: tasks.id } },
    { type: "paragraph" },
  );
  await writeInitial(db, page.id, welcome);
}
