<img src="logo.png" width="88" alt="">

# Mindframe

A self-hosted workspace for documents, wikis and databases. One deployment is one workspace.

![The starting page](docs/screenshot.png)

- **Pages** nest without limit and hold headings, lists, to-dos, toggles, callouts, columns, tables, code, equations, images, files, embeds and links to other pages. Type `/` to add a block, `@` to mention, or write Markdown.
- **Databases** show the same rows as a table, board, list, gallery or calendar, with filters, sorts, column totals and relations. Each row is a page.
- **Files:** paste or drop images and files into a page. They are kept in [Garage](https://garagehq.deuxfleurs.fr).
- **Drawings:** type `/drawing` to draw with [Excalidraw](https://excalidraw.com) on the whole screen.
- **Together:** live editing with cursors, comments on selected text, mentions, an inbox and version history.
- **Sharing:** pages are open to the workspace, private, shared with chosen people or guests, or public through a link.
- **AI assistants** and other apps can read and write the sections you choose, over [MCP](docs/mcp.md).
- **Your look:** give the workspace its own name, icon (an uploaded image or an emoji) and color scheme in **Workspace settings**. There are six schemes, each with a light and a dark version.
- **Your data:** [import](docs/import.md) from Notion, Outline, Markdown and CSV. [Export](docs/export.md) pages as Markdown and CSV, or the whole workspace in an open format that another Mindframe or other software can import.
- **Sign-in** with accounts kept in Mindframe, with [OpenID Connect](docs/sign-in.md) (such as Keycloak), or both.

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

Behind a reverse proxy, set `TRUST_PROXY=true` and let WebSocket connections through. There is [an example](docs/running.md#reverse-proxy).

Every setting is explained in [.env.example](.env.example). Before you rely on it, set up [backups](docs/running.md#backups).

## Documentation

| | |
|---|---|
| [Run Mindframe](docs/running.md) | Reverse proxy, storage for files, backups, updates |
| [Sign-in](docs/sign-in.md) | Invitations, Keycloak and other OpenID Connect providers |
| [Use Mindframe](docs/using.md) | Sections, private pages, favorites, archive, index pages, links, search in a page, drawings, installing it as an app |
| [Import](docs/import.md) | From Notion, Outline, another Mindframe, Markdown and CSV |
| [Export](docs/export.md) | A page, or the whole workspace |
| [Export format](docs/export-format.md) | For software that reads an export of the workspace |
| [Connect apps over MCP](docs/mcp.md) | Set up AI assistants, and what they can do |
| [Develop](docs/development.md) | Set up the project, run the tests |

## License

Copyright (C) 2026 raulbalanza

Mindframe is free software under the [GNU Affero General Public License, version 3](LICENSE). You can use, change and share it, also at work. Whoever passes on a changed version, or lets others use one over a network, has to give those people its complete source code under the same license. There is no warranty.
