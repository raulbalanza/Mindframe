# Connect apps over MCP

[Back to the overview](../README.md)

Mindframe has a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). With it, AI assistants and other apps can search, read and write pages. Each app acts for the person whose key it uses. The server is off until an administrator turns it on.

## Turn it on (administrators)

1. Open **Workspace settings, MCP** from the menu at the top left, and turn on **MCP server**.
2. Under **Access to sections**, choose **No access**, **Read**, or **Read and write** for each section. This is the most that any app can do there. All sections start with no access, also those you add later.

## Create a key (everybody)

1. Open **Your account** from the menu at the bottom left, and go to **Connected apps**.
2. Name the app, and choose what it may do with your **private pages**. It starts with no access, and you can change it later.
3. Select **Create key** and copy the key. It is shown only once. Use one key for each app, so that you can delete them one by one.

The address is `APP_URL` followed by `/mcp`, for example `https://notes.example.com/mcp`. It is shown together with the key. Use HTTPS outside your own network, because the key is sent with every request.

## Set up the app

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

## What apps can do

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
- **Index pages** have no text to read or change. Apps see the pages inside them, and can add more.
- **Files** show up as links that only signed-in people can open. Apps cannot upload any, nor create databases or change their properties.
- **If a section is deleted,** its pages follow the access of the section they move to.

An AI assistant can be misled by what it reads, for example by a page with text copied from elsewhere. Allow writing only in the sections where you need it.

If an app cannot connect, check that it uses the exact address, including `/mcp`, and that `APP_URL` is right. The answer `401` means that the key is missing, wrong or deleted, or that the MCP server is off.
