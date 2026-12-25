# The Mindframe export format

Version 1. This describes the zip file that **Workspace settings, Export** creates in Mindframe, for people who write software that reads it. Every export has a copy of this text in it, as `FORMAT.md`.

## What is in the zip

| Path | What it is |
|---|---|
| `mindframe.json` | The workspace, its sections, people, and lists of all pages and files. Start here |
| `pages/<id>.json` | One page or database with everything about it |
| `pages/<id>.md` | The text of the same page as Markdown. Databases have none |
| `files/<id>/<name>` | Images, drawings and other files, as they were uploaded |
| `FORMAT.md` | This text |

All text is UTF-8. Large exports use ZIP64.

## Two ways to read it

- **The short way:** read `mindframe.json`, go through `pages` in order, and take the text of each page from its `.md` file. Links in there lead to other files in the zip (`<id>.md`, `<id>.json`, `../files/<id>/<name>`).
- **The complete way:** take `body` from the `.json` file. Markdown leaves out colors, column layouts, the sizes of images and who is mentioned; `body` has everything.

## Rules for the whole format

- Check that `format` is `"mindframe-export"` and that you know the `version`. New fields, block types and property types can appear without a new version, so skip what you do not know. The number goes up only when something that is described here changes or disappears.
- `mindframe.json` is written last. If it is missing, the export was interrupted and is not complete.
- Ids are text. Those of pages, people, sections, files and properties are UUIDs and unique in the export.
- **An id can point to something that is not in the export**, because the person who exported could not open it, chose to leave private pages out, or because it is in the trash. Treat it as empty.
- Fields without a value are `null`. In a `body` and in `config`, they can also be missing.
- Times are ISO 8601 in UTC, such as `2026-03-01T09:30:00.000Z`.
- Colors are names: `gray`, `clay`, `ochre`, `moss`, `pine`, `sky`, `indigo`, `plum`, `rose`.
- Text, names and links were written by people. Check them like any other input before you show them as HTML or follow them.

## `mindframe.json`

```json
{
  "format": "mindframe-export",
  "version": 1,
  "exportedAt": "2026-03-01T09:30:00.000Z",
  "url": "https://notes.example.com",
  "workspace": { "name": "Northwind", "icon": "🧭", "iconFileId": null },
  "sections": [{ "id": "…", "name": "Workspace" }],
  "people": [{ "id": "…", "name": "Ada Moreno", "email": "ada@example.com", "role": "admin", "active": true }],
  "pages": [{ "id": "…", "parentId": null, "kind": "page", "title": "Handbook" }],
  "files": [{ "id": "…", "pageId": "…", "name": "plan.pdf", "mime": "application/pdf", "size": 48213, "path": "files/…/plan.pdf", "createdAt": "…", "createdBy": "…" }]
}
```

- `url`: where the workspace was. Links that people pasted look like `<url>/p/<page id>`, so they can be turned into links to the imported pages.
- `workspace`: `icon` is an emoji. If there is a picture instead, `iconFileId` names it.
- `sections`: the groups of pages in the sidebar, in order. They carry no permissions.
- `people`: everybody with an account. `role` is `admin`, `member` or `guest`. People who can no longer sign in have `active: false`. Match them by `email`.
- `pages`: every page, in the order of the sidebar. **Parents always come before their children, and siblings are in the right order**, so pages can be created in one pass. This order is not repeated anywhere else.
- `files`: `path` is `null` when the file was lost before the export. `pageId` is the page it belongs to, or `null` for the icon of the workspace. The `name` in the path can be shortened; the field `name` is the original.

## `pages/<id>.json`

| Field | |
|---|---|
| `id`, `title` | An empty title is shown as “Untitled” |
| `kind` | `page` or `database` |
| `parentId` | The page it is in, or `null` at the top level. **The rows of a database are the pages inside it** |
| `sectionId` | For pages at the top level that are open to the workspace. Otherwise `null` |
| `icon` | An emoji |
| `cover` | `wash:<color>` or `file:<file id>` |
| `template` | Whether it is a template. This counts for the pages inside it too |
| `index` | Whether the page shows the tree of the pages inside it instead of a text. Its `body` is empty then, and its Markdown file lists the pages |
| `locked` | Protected from accidental changes |
| `fullWidth`, `smallText` | How the page is shown |
| `createdAt`, `createdBy`, `updatedAt`, `updatedBy` | Times and ids of people |
| `archivedAt` | When it was archived, or `null`. Pages inside it have a time of their own |
| `access` | Who can open it, see below. `null` means: the same as the page it is in |
| `sharedWith` | People it was shared with: `[{ "personId", "level" }]` |
| `properties` | The values of a row, see [Databases](#databases). Empty for other pages |
| `database` | Only for databases: `{ "properties": […], "views": […] }` |
| `comments` | See [Comments](#comments) |
| `body` | The text, see [Body](#body). `null` for databases |

### Access

`access` is `{ "mode", "level", "ownerId" }`:

- `mode: "workspace"`: all administrators and members can open it. `level` says what members can do.
- `mode: "private"`: only the owner and the people in `sharedWith`. `level` is `null`. **If your software has no private pages, do not show these to everybody without asking.**

The owner can do everything. The levels are `view`, `comment`, `edit` and `full` (edit, share and delete), each including the ones before. Sharing a page with somebody also counts for the pages inside it, except those with an `access` of their own and what is inside them.

## Databases

A database has `properties` (its columns, in order) and `views`. The title of a row is the `title` of its page.

```json
{ "id": "b1…", "name": "Status", "type": "status", "config": { "options": [{ "id": "done", "name": "Done", "color": "pine", "group": "done" }] } }
```

In the page of a row, `properties` has the values by the id of the property: `{ "b1…": "done" }`. Properties without a value are left out.

| `type` | Value | `config` |
|---|---|---|
| `text`, `url`, `email`, `phone` | Text | |
| `number` | Number. For `percent`, 0.25 is 25 % | `format`: `plain`, `comma`, `percent`, `dollar`, `euro`, `pound` |
| `select` | Id of an option | `options`: `[{ "id", "name", "color" }]` |
| `status` | Id of an option | `options`, each also with a `group`: `todo`, `active` or `done` |
| `multi_select` | List of ids of options | `options` |
| `date` | `{ "start", "end" }`. Either `2026-03-01`, a day without a time, or a full time. `end` can be `null` or missing | |
| `person` | List of ids of people | |
| `checkbox` | `true` or `false` | |
| `relation` | List of ids of pages, which are rows of another database | `databaseId`: that database |
| `created_time`, `created_by`, `updated_time`, `updated_by` | Never in `properties`. Take `createdAt`, `createdBy`, `updatedAt` and `updatedBy` of the row | |

### Views

`{ "id", "name", "type", "config" }`, where `type` is `table`, `board`, `list`, `gallery` or `calendar`. Everything in `config` is optional. A property is named by its id; `title` stands for the title of the row.

| `config` | |
|---|---|
| `filters`, `match` | `[{ "propertyId", "operator", "value" }]`. `match` is `all` (the default) or `any` |
| `sorts` | `[{ "propertyId", "direction" }]`, with `asc` or `desc`. Without any, rows are in the order of `pages` in `mindframe.json` |
| `groupBy` | The property that makes the columns of a board. If missing, the first one that fits |
| `dateBy` | The date that places rows in a calendar. If missing, the first one |
| `hidden` | Ids of properties that are not shown |
| `widths` | Widths of columns in pixels, by property |
| `wrap` | Whether long values wrap |
| `calculations` | What is below a column, by property: `count`, `filled`, `empty`, `percent_filled`, `sum`, `average`, `min`, `max` |

Operators are `contains`, `not_contains`, `is`, `is_not`, `gt`, `gte`, `lt`, `lte`, `before`, `after`, `within`, `empty` and `not_empty`. `within` takes `today`, `past_week`, `past_month`, `next_week` or `next_month` as its value.

## Comments

`[{ "id", "threadId", "authorId", "body", "quote", "createdAt", "editedAt", "resolvedAt", "resolvedBy" }]`, oldest first.

- `threadId` is `null` for the first comment of a discussion. Replies name that first comment.
- `quote` is the text of the page that the discussion is about, as it was when it began. It is `null` when it is about the whole page. The place in the page is not in the export.
- `body` is plain text. Mentions of people are written as `@[Ada Moreno](<person id>)`.

## Body

A tree of nodes: `{ "type", "attrs", "content", "marks", "text" }`, in the JSON form of a [ProseMirror](https://prosemirror.net) document. Only `type` is always there. The root is `doc`.

```json
{
  "type": "doc",
  "content": [
    { "type": "heading", "attrs": { "level": 2, "id": "…" }, "content": [{ "type": "text", "text": "Plan" }] },
    { "type": "paragraph", "attrs": { "id": "…" }, "content": [
      { "type": "text", "text": "Read " },
      { "type": "text", "text": "this", "marks": [{ "type": "bold" }] }
    ] }
  ]
}
```

### Blocks

Most blocks have an `id`, unique in their page. Blocks of text and lists can have `ink` (color of the text) and `wash` (color behind it).

| `type` | Content | Attributes |
|---|---|---|
| `paragraph` | Inline | |
| `heading` | Inline | `level`: 1 to 3 |
| `blockquote` | Blocks | |
| `bulletList` | `listItem` | |
| `orderedList` | `listItem` | `start`: the first number |
| `listItem` | A paragraph, then blocks | |
| `taskList` | `taskItem` | |
| `taskItem` | A paragraph, then blocks | `checked` |
| `codeBlock` | Text | `language`: such as `javascript`, or `null` |
| `horizontalRule` | | |
| `callout` | Blocks | `emoji`, `color` |
| `details` | `detailsSummary`, `detailsContent` | A block that folds |
| `detailsSummary` | Text | The line that is always shown |
| `detailsContent` | Blocks | What folds away |
| `columns` | 2 to 4 `column` | |
| `column` | Blocks | |
| `table` | `tableRow` | |
| `tableRow` | `tableHeader`, `tableCell` | |
| `tableHeader`, `tableCell` | Blocks | `colspan`, `rowspan`, `colwidth` (list of pixels), `align` |
| `blockMath` | | `latex` |
| `imageBlock` | | `fileid`, or `url` for an image from another site; `width` in pixels, `caption` |
| `drawing` | | `fileid`: an SVG file with an [Excalidraw](https://excalidraw.com) scene inside; `width`, `caption`, `text` (all words in it), `photos` (whether there are photos in it) |
| `fileBlock` | | `fileid`, `name`, `size` in bytes, `mime` |
| `embed` | | `url`, `height` in pixels |
| `subpage` | | `pageid`: a link to a page, shown as a block. Often one inside this page, but not always; the tree comes from `parentId` only |
| `databaseBlock` | | `pageid`: a database shown inside the page |
| `tableOfContents` | | Made from the headings |

### Inline

| `type` | Attributes |
|---|---|
| `text` | The text is in `text`, its formatting in `marks` |
| `hardBreak` | A new line in the same block |
| `inlineMath` | `latex` |
| `mention` | `kind`, `target` and `label`, the text that is shown. `kind` is `user` (`target` is the id of a person), `page` (the id of a page) or `date` (a day such as `2026-03-01`). `key` can be ignored |

### Marks

`bold`, `italic`, `underline`, `strike` and `code` have no attributes. `link` has `href`, and other attributes that can be ignored. `ink` and `wash` have a `color`.

## What is not in the export

- The trash, old versions of pages, favorites and notifications
- Public links, which would stop working anyway
- Passwords, keys, photos of people, and settings of the workspace other than its name, icon and sections
- Private pages of other people. An administrator cannot open them, so they are not in the export, unless they were shared with the person who exported. Even these, and the person's own, are only in there when that was chosen.

A page whose parent is not in the export is at the top level in it. Its `access` then says who can open it.
