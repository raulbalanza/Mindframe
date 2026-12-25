<img src="logo.png" width="88" alt="">

# Mindframe

A self-hosted workspace for documents, wikis and databases. One deployment is one workspace.

![The starting page](docs/screenshot.png)

- **Pages** nest without limit and hold headings, lists, to-dos, toggles, callouts, columns, tables, code, equations, images, files, embeds and links to other pages. Type `/` to add a block, `@` to mention, or write Markdown.
- **Find in a page** with Ctrl+F (⌘F on a Mac) or from the menu of the page. It looks in the title, the text, databases and closed toggles, and ignores case and accents. Enter goes to the next match, Shift+Enter to the previous one.
- **Databases** show the same rows as a table, board, list, gallery or calendar, with filters, sorts, column totals and relations. Each row is a page.
- **Files:** paste or drop images and files into a page. They are kept in [Garage](https://garagehq.deuxfleurs.fr).
- **Drawings:** type `/drawing` to draw with [Excalidraw](https://excalidraw.com) on the whole screen. **Done** saves the drawing, and the page shows it as a picture that only **Edit drawing** opens for changes. If two people change the same drawing at once, both versions are kept.
- **Together:** live editing with cursors, comments on selected text, mentions, an inbox and version history.
- **Sharing:** pages are open to the workspace, private, shared with chosen people or guests, or public through a link.
- **AI assistants** and other apps can read and write the sections you choose, over [MCP](#connect-apps-over-mcp).
- **Your look:** give the workspace its own name, icon (an uploaded image or an emoji) and color scheme in **Workspace settings**. There are six schemes, each with a light and a dark version.
- **Your data:** import from Notion, Outline, Markdown and CSV. Export any page with everything below it as Markdown and CSV, or [the whole workspace](#export-the-workspace) in an open format that another Mindframe or other software can import.
- **Sign-in** with accounts kept in Mindframe, with OpenID Connect (such as Keycloak), or both.

## Run it

You need Docker.

```sh
cat > .env <<EOF
APP_URL=https://notes.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
S3_ACCESS_KEY=GK$(openssl rand -hex 12)
S3_SECRET_KEY=$(openssl rand -hex 32)
EOF
docker compose up -d --build
```

Mindframe listens on `127.0.0.1:3000`. Set `PUBLISH=0.0.0.0:3000` to change that. Open `APP_URL` right away: **the first person to sign in sets up the workspace and becomes its administrator.**

`APP_URL` has to be the exact address in the browser. To try it on your own machine, use `http://localhost:3000`.

Behind a reverse proxy, set `TRUST_PROXY=true` and let WebSocket connections through (path `/live`). With Caddy this is all it takes:

```
notes.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Every setting is explained in [.env.example](.env.example).

### Files

`docker compose` starts Garage next to Mindframe and creates its bucket and key from the two `S3_` lines above. The keys must keep that form: `GK` and 24 hexadecimal digits, and 64 hexadecimal digits. Garage is not reachable from outside. People get files through Mindframe, which checks that they may see the page.

Files can be up to 50 MB; change that with `MAX_UPLOAD_MB`. If you have a Garage already, or another storage that speaks S3, put its address, bucket and region into the `app` service in `docker-compose.yml` and remove the `garage` service.

### Version

The bottom of every settings page shows the commit that Mindframe was built from, such as *version 55b02d3*. Build from a git checkout, or it says *unknown version*.

### Backups

Save the Postgres database (`docker compose exec postgres pg_dump -U mindframe mindframe`) and the `garage` volume. Database migrations run by themselves when a new version starts.

Run one instance of the app. Live editing keeps open documents in memory, so two instances side by side would not see each other's changes.

## Move from Notion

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

The import adds everything or nothing, and tells you at the end what needs attention. Importing again adds a second copy. The limit for the size of the file is the same as for Outline.

## Move from Outline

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

The import adds everything or nothing, and tells you at the end what needs attention. Importing again adds a second copy. Backups can be up to 5 GB; `MAX_IMPORT_MB` changes that. If a proxy stands in front of Mindframe, it has to allow uploads of that size.

## Export the workspace

An administrator opens **Workspace settings, Export** and gets a zip file with all pages, databases, comments and files, and the names and email addresses of the people. It is meant for moving to another Mindframe or to other software: everything is JSON, with the text of every page as Markdown too. The format is described in [docs/export-format.md](docs/export-format.md), which is also in every export.

- Private pages are left out unless you include them, and then only those you can open. Everybody can export their own from the menu of a page, as Markdown and CSV.
- The trash, old versions, public links and passwords are not in it. It does not replace a [backup](#backups).

### Import it into another Mindframe

1. Set up the other Mindframe and invite your team with the same email addresses. People are matched by them, and only during the import. Accounts are not created.
2. There, an administrator opens **Workspace settings, Import**, chooses **Mindframe**, the section to import into and what happens to private pages, and chooses the zip file as it is. By default, pages go to the same sections as before, and missing sections are added.

| In the export | In the other Mindframe |
|---|---|
| Pages, databases with their views, templates, the archive, files, dates, authors | The same |
| Who can open a page | The same, for people with an account there and a confirmed email address. An invitation confirms it, open sign-up does not |
| Private pages | Your choice: they go back to their owners (the default), are open to the workspace, or left out. When their owner has no account, they belong to the person who imports. In the section **Private**, only that person sees anything of the import |
| Comments | Kept with the text they are about, but no longer marked in the page |
| Links to pages, also as pasted addresses | Lead to the imported pages |
| Name, icon and settings of the workspace | Not imported |

The import adds everything or nothing, and tells you at the end what needs attention. Importing again adds a second copy. The limit for the size of the file is `MAX_IMPORT_MB`.

## Sections

The sidebar is divided into sections. A new workspace has one, called *Workspace*. Administrators add, rename, sort and delete sections in **Workspace settings**. When one is deleted, its pages move to another section.

Every member sees all sections and can add pages to them, drag pages from one to another, and choose one when importing Markdown or CSV. Sections do not limit who can open a page; that is set on the page itself, under **Share**. Guests see no sections, only the pages shared with them.

### Private pages

**Private** is a special section that everyone has for themselves, for pages that only they can see until they share them. An administrator can turn that off for the whole workspace in **Workspace settings**. Then:

- New pages and imports go to the first section unless another one is chosen, and pages cannot be made private at the top level. Guests add pages inside the pages shared with them.
- Private pages that already exist stay private and can still be edited. Their owners can move them to the workspace. Administrators do not get to see them.
- A page inside another one can still be limited to chosen people.

## Connect apps over MCP

Mindframe has a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). With it, AI assistants and other apps can search, read and write pages. Each app acts for the person whose key it uses. The server is off until an administrator turns it on.

### Turn it on (administrators)

1. Open **Workspace settings, MCP** from the menu at the top left, and turn on **MCP server**.
2. Under **Access to sections**, choose **No access**, **Read**, or **Read and write** for each section. This is the most that any app can do there. All sections start with no access, also those you add later.

### Create a key (everybody)

1. Open **Your account** from the menu at the bottom left, and go to **Connected apps**.
2. Name the app, and choose what it may do with your **private pages**. It starts with no access, and you can change it later.
3. Select **Create key** and copy the key. It is shown only once. Use one key for each app, so that you can delete them one by one.

The address is `APP_URL` followed by `/mcp`, for example `https://notes.example.com/mcp`. It is shown together with the key. Use HTTPS outside your own network, because the key is sent with every request.

### Set up the app

Apps connect over HTTP (“streamable HTTP”) and send the key in a header: `Authorization: Bearer <key>`. Replace the address and the key in these examples.

**Claude Code**

```sh
claude mcp add --transport http mindframe https://notes.example.com/mcp --header "Authorization: Bearer mf_..."
```

**Cursor**, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "mindframe": {
      "url": "https://notes.example.com/mcp",
      "headers": { "Authorization": "Bearer mf_..." }
    }
  }
}
```

**VS Code**, in `.vscode/mcp.json`. It asks for the key, so that the key does not end up in the file:

```json
{
  "inputs": [{ "type": "promptString", "id": "mindframe-key", "description": "Mindframe key", "password": true }],
  "servers": {
    "mindframe": {
      "type": "http",
      "url": "https://notes.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:mindframe-key}" }
    }
  }
}
```

**Apps that only start local servers** can use the [mcp-remote](https://www.npmjs.com/package/mcp-remote) bridge, which needs Node.js:

```json
{
  "mcpServers": {
    "mindframe": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://notes.example.com/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer mf_..." }
    }
  }
}
```

Apps that can only sign in with OAuth, and cannot send a header, do not work with it yet.

### What apps can do

| Tool | With **Read** | With **Read and write** |
|---|---|---|
| `list_sections`, `list_pages`, `search`, `read_page`, `read_database` | ✓ | ✓ |
| `create_page` (also adds rows to a database), `update_page`, `edit_text`, `append_text`, `move_page`, `trash_page` | | ✓ |

- **For you, and never more than you.** An app can open and change what its owner can, as far as the section allows it. Pages limited to chosen people are open to it only if they are open to you. What it changes appears under your name.
- **Private pages** follow the choice in the key instead: your own, and those that others share with you from theirs.
- **Always out of reach** are the archive, the trash and templates. Locked pages can be read, but not changed.
- **Who can see a page stays the same.** Apps cannot make private pages public or the other way round, not even by moving them.
- **Keys stop working** when you delete them, when your account is deactivated, or while the MCP server is off. A new password does not change them, so delete a key that somebody else may have.
- **Changes can be undone.** Before an app changes a text, the version from before is saved in the version history, where changes by apps are marked with “over MCP”. Deleted pages stay in the trash for 30 days.
- **Texts are Markdown.** Blocks an app does not touch keep everything, such as comments, colors and drawings. A block it does change can lose what Markdown cannot say: comments and colors on single words, mentions of people, or the columns around it.
- **Files** show up as links that only signed-in people can open. Apps cannot upload any, nor create databases or change their properties.
- **If a section is deleted,** its pages follow the access of the section they move to.

An AI assistant can be misled by what it reads, for example by a page with text copied from elsewhere. Allow writing only in the sections where you need it.

If an app cannot connect, check that it uses the exact address, including `/mcp`, and that `APP_URL` is right. The answer `401` means that the key is missing, wrong or deleted, or that the MCP server is off.

## Install it as an app

Mindframe can be installed from the browser, so that it opens in a window of its own and has an icon among the other apps. The app has the name of the workspace.

- **Chrome and Edge:** the install button in the address bar, or **Install app** in the menu on Android
- **Safari on iPhone and iPad:** **Share, Add to Home Screen**
- **Safari on a Mac:** **File, Add to Dock**

Browsers only offer this when Mindframe is reached over HTTPS (or on `localhost`). The app needs a connection: pages cannot be read or edited offline.

## Favorites

A favorite with pages inside it can be unfolded in the sidebar, like in the workspace list. An administrator can turn that off for the whole workspace in **Workspace settings**.

## Archive

Archive a page to keep it without having it around. It can still be opened, searched and exported, but not changed, and it leaves the sidebar, favorites, databases and public links. The pages inside it go along. **Archive** in the sidebar lists everything, and **Restore** puts a page back in its place.

When only a page inside another one is archived, the archive shows the pages above it as empty, read-only copies, so that the hierarchy stays the same. An administrator can turn that off in **Workspace settings**; archived pages are then listed without their parents.

Unlike the trash, the archive is never emptied by itself. Moving a page to the trash takes the archived pages inside it along.

## Sign-in

### Accounts in Mindframe

People join by invitation from **Workspace settings, Members**. With `SMTP_URL` set, invitations and password resets go out by email. Without it, an administrator gets a link to pass on. An administrator can also allow open sign-up in **Workspace settings**.

### Keycloak

1. In your realm, create a client with type *OpenID Connect*. Turn on *Client authentication* and keep *Standard flow*.
2. Set *Valid redirect URIs* to `https://notes.example.com/auth/oidc/callback` and *Valid post logout redirect URIs* to `https://notes.example.com/login`.
3. Copy the secret from the *Credentials* tab, and add to `.env`:

   ```sh
   OIDC_ISSUER=https://keycloak.example.com/realms/your-realm
   OIDC_CLIENT_ID=mindframe
   OIDC_CLIENT_SECRET=...
   OIDC_NAME=Keycloak
   ```

The issuer address has to work both from the browser and from inside the container.

Who gets in:

| Setting | Effect |
|---|---|
| `OIDC_AUTO_PROVISION=false` | Only people with an invitation can join |
| `OIDC_ALLOWED_DOMAINS=example.com` | Only verified addresses at these domains can join without an invitation |
| `OIDC_ROLE_CLAIM=groups` with `OIDC_REQUIRED_VALUES=staff` | Only members of the group can sign in |
| `OIDC_ROLE_CLAIM=groups` with `OIDC_ADMIN_VALUES=mindframe-admins` | The group decides who is an administrator, checked at every sign-in |
| `PASSWORD_LOGIN=false` | Single sign-on is the only way in |

For groups, add a *Group Membership* mapper to the client's dedicated scope, with the claim name `groups` and *Full group path* turned off. Realm roles work too: `OIDC_ROLE_CLAIM=realm_access.roles`, with *Add to ID token* or *Add to userinfo* turned on for that mapper.

If somebody already has a Mindframe account with the same email address, the two are joined only when Keycloak marks the address as **verified**. Otherwise they sign in with their password and choose **Connect** in their settings. This keeps anyone from taking over an account by typing its address into Keycloak.

Other OpenID Connect providers work the same way with their own issuer address.

## Develop

You need Node 22 and Docker.

```sh
npm install
docker compose -f docker-compose.dev.yml up -d   # Postgres, Garage, and a Keycloak with test users
npm run dev                                      # http://localhost:5173
```

The first run copies `.env.example` to `.env`, which already points to the Keycloak above. Its test users are `olivia` (password `olivia`, verified email, in `mindframe-admins`) and `noah` (password `noah`, email not verified).

| Command | |
|---|---|
| `npm test` | Unit and API tests, on an in-memory Postgres |
| `npm run build && npm run test:e2e` | Browser tests with Chrome. They need the services above and use a database and a bucket called `e2e` |
| `npm run typecheck` | |
| `npm run db:generate` | Write a migration after changing `server/db/schema.ts` |

- `shared/`: rules used on both sides, such as access levels, database filters and the document format
- `server/`: Fastify and tRPC on Postgres, with Hocuspocus and Yjs for live editing
- `web/`: React, with Tiptap for the editor
