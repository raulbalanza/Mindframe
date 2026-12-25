# Mindframe

A self-hosted workspace for documents, wikis and databases. **One deployment is one workspace**; do not add multi-workspace support. People sign in with native accounts, OIDC (such as Keycloak), or both. `README.md` is the overview for users, and `docs/` has the details, one file for each topic; read them for product behavior.

**Never copy code from other products**, and do not mention competing ones in code or documentation. The only exceptions are the imports from other products: their code, their options and their guides in `docs/import.md`.

**The license is AGPL-3.0** (`LICENSE`). Add only packages whose license is compatible with it, such as MIT, ISC, BSD, Apache-2.0 or MPL-2.0.

## Commands

| | |
|---|---|
| `docker compose -f docker-compose.dev.yml up -d` | Postgres (5439), Garage (3900), Keycloak (8089) |
| `npm run dev` | API on 3000 and Vite on 5173, both reload by themselves. Open 5173 |
| `npm run typecheck` | |
| `npm test` | Vitest, seconds, in-memory Postgres (PGlite), no services needed |
| `npx vitest run test/pages.test.ts -t "name"` | One test |
| `npm run build && npm run test:e2e` | Playwright with Chrome, under a minute. Runs the **build**, so build first |
| `npx playwright test e2e/files.spec.ts --project=app` | One browser test file |
| `npx drizzle-kit generate --name short_name` | Migration after changing `server/db/schema.ts` |

A change is done when types, unit tests, build and browser tests pass. For visible changes, also look at a screenshot (tests write them to `test-results/shots/`), in dark mode too.

- Check whether the dev server is already running (ports 3000 and 5173) before starting one.
- The `mindframe` database and bucket hold the user's real data. Do not test in them. Browser tests use port 3100 and a database and bucket called `e2e`, which they empty first.
- Commit only when asked.

## Stack

A single ESM TypeScript package on Node 22. Fastify, tRPC, Drizzle on Postgres, Hocuspocus and Yjs; React 19, Vite, Tiptap 3, TanStack Query, Radix, React Router. Plain CSS. Files go to Garage (S3), or to `DATA_DIR` when no `S3_*` is set. Imports include the file extension (`./page.tsx`).

`shared/` is used by both sides, `server/` is bundled by esbuild with its packages left in `node_modules`, `web/` is built by Vite. `npm prune --omit=dev` runs in the image, so anything the **server** imports must be in `dependencies`.

## Where things are

**shared/**: `access.ts` (levels, roles, `resolveLevel`), `database.ts` (property types, filters, sorts, calculations), `order.ts` (fractional positions), `urls.ts` (`safeUrl`, `embedUrl`), `editor/schema.ts` (document schema), `editor/json.ts` (plain text, links, mentions), `editor/markdown.ts` (both directions).

**server/**
- `server.ts` sets up HTTP, CSP, WebSockets and the regular clean-up; `app.ts` is the `App` object that handlers get; `env.ts` reads all settings (document new ones in `.env.example`)
- `access.ts`: permission checks. `pages.ts`: create, move, copy, trash, archive. `sections.ts`: sections of the sidebar, and where new pages go (`placeFor`). `docs.ts`: page bodies
- `routers/`: the tRPC API. `trpc.ts`: `publicProcedure`, `authed`, `memberOnly`, `adminOnly`
- `workspace-export.ts`: the export of the whole workspace for other software. `export.ts` has the routes and the export of a page as Markdown and CSV. Both write with `lib/zip.ts`
- `files.ts`, `export.ts` and `imports/index.ts` are plain HTTP routes (`/files`, `/export`, `/import`), because they stream
- `auth/`: accounts, sessions, OIDC. `import.ts`: single Markdown and CSV files
- `imports/`: what all imports share. `index.ts` has the route, the list of sources and the `Importer` (one at a time), `write.ts` saves pages, databases and files, all or nothing. `mindframe/` reads the export of a workspace (`archive` the zip, `import` people, access and databases, `convert` the bodies and views). `outline/` reads a JSON backup (`backup` the zip, `convert` the documents). `notion/` reads an HTML export (`archive` the zip and its pages, `import` works out the tree and the databases, `convert` the bodies, `columns` the properties, `dates`)
- `mcp/`: the endpoint for apps (`/mcp`). `index.ts` checks the key, `tools.ts` has the tools, `reach.ts` says what apps may open, `body.ts` turns changed Markdown back into blocks, `values.ts` does the same for properties
- `search.ts`: the search, for people and apps
- `events.ts`: tells browsers what changed. `notify.ts`: inbox

**web/src/**
- `app.tsx` (sign-in and public routes), `shell/shell.tsx` (all other routes), `shell/` (sidebar, home, search, inbox, archive, trash)
- `page/` (page screen, comments, history, sharing, `find.tsx` for the search inside a page, `index-tree.tsx` for index pages, `public.tsx`), `database/` (views, cells), `settings/`
- `editor/`: `editor.tsx` (live and static documents), `blocks.tsx` (node views), `commands.ts` (slash menu), `files.ts` (paste, drop, uploads), `links.ts` (clicks on links), `toolbar.tsx`, `menus.tsx`, `drawing.tsx` and `canvas.tsx` (Excalidraw)
- `lib/`: `api.ts` (tRPC client, uploads, errors), `actions.ts` (shared mutations), `live.ts` (applies events), `store.ts` (`stored()`, values in localStorage), `session.tsx`
- `ui/kit.tsx`: use its `Menu`, `Popover`, `Dialog`, `Confirm`, `IconButton`, `Switch` and so on before writing new ones. `ui/toast.tsx`
- `styles/tokens.css`: all colors, with `light-dark()`. Use the variables, never fixed colors. The color schemes of the workspace (`SCHEMES` in `shared/colors.ts`) are the same colors in another hue, set by `data-scheme`: a new color of the interface has to be added to both blocks. `--accent` is for what is active and follows the scheme; `--pine-ink` and the other named colors are for what people color, and do not

## Rules that are easy to break

**Access**
- Levels are view < comment < edit < full; roles are admin, member, guest; a page's mode is `inherit`, `workspace` or `private`. `resolveLevel` walks up to the first page that does not inherit.
- Every handler that touches a page goes through `requirePage(db, actor, id, level)`, and public ones through `requireShared`. Pages out of reach answer "not found", not "forbidden". Administrators do **not** see other people's private pages.
- `requirePage` hides trashed pages and refuses anything above `view` on archived ones, unless told `{ trashed: true }` or `{ archived: true }`.
- Every list of pages has to filter by itself: leave out trashed pages, pages the person cannot open, and usually templates. Archived pages stay out of the tree, favorites, recent pages, backlinks, databases, copies and public links, but can be found in search and exported on their own.
- After changing permissions, locks, trash or archive, call `docs.recheck(ids)`, so that open documents reconnect with the right permissions.

- An app over MCP acts for the person who made its key (`mcp_keys`, table and router). It can do what they can, at most what `sections.mcpAccess` allows, and with private pages what the key allows (`privateAccess`). Every tool goes through `reachOf` or `requireReach` in `reach.ts`, never `requirePage` alone, and none may change who can see a page. What apps write is marked in `page_content.mcp` and `revisions.mcp`.

**Tree**
- `trashRootId` and `archiveRootId` name the page that took the others along, so that restoring brings back exactly those. The trash is emptied after 30 days, the archive never.
- Changes to the structure take `lockTree(tx)` in their transaction. Get positions from `positionFor`; it counts hidden siblings too, so that restored pages do not collide.
- A database is a page with `kind: "database"`, and its rows are its child pages. Values are in `pages.properties`.
- The top level is divided into sections (table `sections`), all open to every member; they carry no permissions. `pages.sectionId` counts only at the top level while the access is `workspace`; without one, the page is in the first section. "Private" is not a row in that table: it is every top-level page with `private` access, shown to its owner. In the API a section is an id, `"private"`, or `"workspace"` for the first one.
- Workspace settings are columns of the single `workspace` row: `openSignup`, `privateSpace`, `favoriteSubpages`, `archiveHierarchy`, `colorScheme`. Its icon is an emoji (`icon`) or an uploaded picture (`iconFileId`), never both; show it with `WorkspaceIcon`.

**Page bodies**
- The Yjs state in `page_content` is the source of truth; `text` is only for search. Never write a body to the table while it may be open: use `docs.replace`, `docs.rewrite` (keeps the blocks that did not change), `docs.append` or `docs.edit`, and `writeInitial` for new pages. `docs.read` includes unsaved changes.
- Index pages (`pages.isIndex`) show the tree of the pages inside them (`pagesBelow`, `web/src/page/index-tree.tsx`). Their body is empty and cannot be opened for editing: whatever writes bodies has to refuse them or turn the flag off.
- Live documents are kept in memory, so only one instance of the server may run.
- Node names and attributes in `shared/editor/schema.ts` are the stored format. Renaming one breaks existing pages.
- Copying pages replaces UUIDs in bodies by text search, so keep references as plain UUIDs.

**Live updates**: a mutation calls `events.broadcast(...)` with ids only, and `web/src/lib/live.ts` refetches. New kinds of data need a case there.

**Files** are always served by Mindframe at `/files/:id`, which checks access to their page (`?share=` on public pages); the storage is never exposed. In the editor, get addresses from `useFileUrl()`.

**The export format** in `docs/export-format.md` is a promise to other software. A new block, mark, property type or field of a page has to be added to `workspace-export.ts` and that document (a test compares the names). `server/mindframe/` reads the format back, so a new field belongs there too (a test exports, imports and exports again, and compares). Additions keep the version; changing or removing something needs a new one. The export contains only what the person can open: names of other pages must not get out either, for example in the label of a mention.

**Security policy** (`server/server.ts`): scripts, fonts and connections only from the app itself, without `eval` or WebAssembly; only images, media and embedded frames may come from other sites. Do not loosen it for a library. It does not apply on the Vite dev server, so check new libraries in the build. Links from people go through `safeUrl`.

**Migrations** run at start. Never change one that exists; add a new one, including its `meta` files.

## Adding a block to the editor

1. Node in `shared/editor/schema.ts`, added to `schemaExtensions` and, usually, `BLOCKS_WITH_ID`
2. `plainText` in `json.ts` (search) and `toMarkdown` in `markdown.ts` (export)
3. View in `web/src/editor/blocks.tsx`, wrapped in `Block`, added to `blockViews`
4. Entry in `SLASH_ITEMS` in `commands.ts`
5. It must also work read-only, on public pages and in the history, where there is no live editor and maybe no signed-in person. Use `editor.isEditable` and `useDocScope()`
6. Load large libraries only when needed (`lazy`)

## Things learned the hard way

- **Fields inside blocks:** blocks are draggable, and Chrome does not focus a field inside the selection. `enterField` in `Block` handles both. Keep a local draft in the field (see `CaptionField`), or the cursor jumps to the end while typing.
- **Links in a text** need `followLink` (`editor/links.ts`): browsers do not follow them where text can be edited.
- **After inserting a block**, move the cursor behind it. A block that stays selected is replaced by the next letter typed.
- **Uploads and other slow work** must find their block again by `id`, not by position, because others edit meanwhile.
- **The sidebar is outside the page routes**, so `useParams()` is empty there. Use `useMatch("/p/:id")`.
- **Drawings** are SVG files with the Excalidraw scene inside. Each save uploads a new file; if the block changed or disappeared meanwhile, the drawing is added as a second block, so nothing is lost.
- **Excalidraw** wants a public font server. The plugin in `vite.config.ts` serves the fonts locally and removes that address; the build fails on purpose if an update changes that line. Its "subsetting" warnings in the console are expected.
- **`overrides` in `package.json`** replace vulnerable packages below Excalidraw. Check `npm audit` when updating it.
- **Finding in a page** works on the DOM of the `article`, not on the document, and paints with CSS highlights. Tools inside the article (buttons, bars) have to be in `NOT_TEXT` in `find.tsx`, and fields with text people wrote in `FIELDS`.
- **The version** at the bottom of the General settings is the commit, read from `.git` by `vite.config.ts` when building. `.dockerignore` lets only the few files through that this needs. The dev server says "development".
- **Installing as an app:** `/manifest.webmanifest` comes from `server.ts`, because it has the name of the workspace. `web/public/sw.js` only shows `offline.html` when the server cannot be reached; it must not cache the app or pages. It is registered in the build only.

## Tests

- `test/notion-export.ts` builds an export by hand, in the shape of a real one; the browser tests use it too. All imports are in `e2e/import.spec.ts`, because the server does one at a time.
- `test/mcp.test.ts` talks to `/mcp` with the official client. A new tool needs a test of what it must *not* reach.
- `test/harness.ts`: `startServer()` gives a complete server, `setup()` creates the administrator, `join(name, role)` adds people. Test permissions here, including what people must *not* see.
- `e2e/helpers.ts`: `newPage`, `slash`, `body`, `join` (the name becomes the email address, so use plain ASCII). All files share one workspace and run in parallel: use page titles of their own. `setup.ts` signs in first, so do not use `--no-deps`.
- Tests that change workspace settings go in `e2e/settings.spec.ts`, which runs alone at the end.
- Use real mouse and keyboard actions for editor bugs. Wait for what is on screen instead of fixed times.

## Style

- Simple, compact code without needless abstraction. Comments say why, not what.
- Texts in the interface are plain English in sentence case, say what happened and what to do next, and name things as people know them. Errors for people are `badRequest(...)` on the server and `ExplainedError` in the browser.
- The logo is drawn twice: `Logo` in `ui/kit.tsx` (follows the theme and the color scheme) and `web/public/icon.svg` (white on pine). `logo.png` (512, repository), `web/public/icon.png` (48), `icon-192.png`, `icon-512.png`, `icon-maskable.png` (512, square corners, mark a little smaller) and `apple-touch-icon.png` (180, square corners, mark a little smaller) are made from the latter; change all of them together.
- The look: a sheet of paper on a mat, in sage with pine for what is active (or the scheme the workspace chose), ochre for what people said. Everything needs an accessible name; the browser tests find things by it.
- Describe user-facing changes in the file in `docs/` they belong to, and in `README.md` only what matters to everybody. Give a new file a line in its table. Keep this file up to date when something here changes.
