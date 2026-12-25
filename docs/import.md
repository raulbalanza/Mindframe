# Import

[Back to the overview](../README.md)

**Markdown and CSV files** can be imported by everybody, with **Import** on the start page or **Import into this page** in the menu of a page in the sidebar. A Markdown file becomes a page, a CSV file becomes a database.

Administrators can import whole workspaces, from **Workspace settings, Import** in the menu at the top left:

- [From Notion](#from-notion)
- [From Outline](#from-outline)
- [From another Mindframe](#from-another-mindframe)

For all of these:

- The import adds everything or nothing, and tells you at the end what needs attention. Importing again adds a second copy.
- Files can be up to 5 GB; `MAX_IMPORT_MB` changes that. If a proxy stands in front of Mindframe, it has to allow uploads of that size.

## From Notion

1. Set up Mindframe and invite your team, with the same names as in Notion. The export has no email addresses, so people are matched by name, and only during the import. When two accounts share a name, neither is used.
2. In Notion, go to **Settings, General** and choose **Export all workspace content**. To move only a part, use **Export** in the menu of a page, with its subpages.
3. Choose **HTML** as the format and **Everything** as the content. *Markdown & CSV* leaves out too much to be imported. Leave comments out, because they are not imported.
4. In Mindframe, an administrator opens **Workspace settings, Import** from the menu at the top left, chooses **Notion**, the section to import into and what happens to private pages, and chooses the zip file as it is.

| In Notion | In Mindframe |
|---|---|
| Teamspaces | A page at the top level for each, with its pages below it. When there is only one, its pages go to the top level |
| Pages in “Private & Shared” | Your choice: private to the person who imports them (the default), open to the workspace, or left out |
| All other pages, also those of closed teamspaces | Open to everybody who can see the section. The export does not say who had access. Older exports have no “Private & Shared” folder, so everything in them counts as open; import them into **Private** if in doubt |
| Text, colors, lists, toggles, callouts, columns, tables, code, equations, embeds, links between pages | The same. Heading 4 becomes heading 3, and more than four columns become several rows |
| Images, files and covers | Kept in Mindframe |
| Databases | Databases with a table view. Linked views show the original database. Other views, filters and sorts are not in the export |
| Properties | The same type, when all values fit it. Otherwise the property becomes text, so that nothing gets lost |
| Groups of a status property | Guessed from the names and colors of the options, because they are not in the export |
| Formulas and rollups | Their last result |
| Files in properties | At the end of the page of their row |
| Icons | Emoji only |
| Times | Read in the time zone of the browser that imports |
| Comments, old versions, authors of pages, share links, buttons | Not imported |

## From Outline

1. Set up Mindframe and invite your team. Authors and mentions are matched to people by email address, and only during the import.
2. In Outline, go to **Settings, Export** and export the workspace as **JSON**, with attachments. Tick private collections if you want them.
3. In Mindframe, an administrator opens **Workspace settings, Import** from the menu at the top left, chooses **Outline**, the section to import into and what happens to private collections, and chooses the zip file. In the section **Private**, only the person who imports sees the result.

| In Outline | In Mindframe |
|---|---|
| Collection | A page at the top level, with the documents below it in the same order |
| Collection open to everyone, to read or to write | Open to the workspace, with view or edit access |
| Private collection | Your choice: private to the person who imports it (the default), open to the workspace, or left out. Who had access is not in the export |
| Text, tables, notices, toggles, code, math, embeds, mentions, links between documents, dates | The same |
| Attachments | Kept in Mindframe, on every page that uses them |
| Collection and document icons | The closest emoji |
| Heading 4 | Heading 3 |
| Table cell colors, uploaded emoji, Mermaid diagrams | Not kept; diagrams stay as code |
| Comments, old versions, drafts, templates, archived documents, share links, members and groups | Not in Outline's export |

## From another Mindframe

1. Set up the other Mindframe and invite your team with the same email addresses. People are matched by them, and only during the import. Accounts are not created.
2. In the old one, [export the workspace](export.md).
3. In the new one, an administrator opens **Workspace settings, Import**, chooses **Mindframe**, the section to import into and what happens to private pages, and chooses the zip file as it is. By default, pages go to the same sections as before, and missing sections are added.

| In the export | In the other Mindframe |
|---|---|
| Pages, databases with their views, templates, the archive, files, dates, authors | The same |
| Who can open a page | The same, for people with an account there and a confirmed email address. An invitation confirms it, open sign-up does not |
| Private pages | Your choice: they go back to their owners (the default), are open to the workspace, or left out. When their owner has no account, they belong to the person who imports. In the section **Private**, only that person sees anything of the import |
| Comments | Kept with the text they are about, but no longer marked in the page |
| Links to pages, also as pasted addresses | Lead to the imported pages |
| Name, icon and settings of the workspace | Not imported |
