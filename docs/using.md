# Use Mindframe

[Back to the overview](../README.md)

## Sections

The sidebar is divided into sections. A new workspace has one, called *Workspace*. Administrators add, rename, sort and delete sections in **Workspace settings**. When one is deleted, its pages move to another section.

Every member sees all sections and can add pages to them, drag pages from one to another, and choose one when importing Markdown or CSV. Sections do not limit who can open a page; that is set on the page itself, under **Share**. Guests see no sections, only the pages shared with them.

### Private pages

**Private** is a special section that everyone has for themselves, for pages that only they can see until they share them. An administrator can turn that off for the whole workspace in **Workspace settings**. Then:

- New pages and imports go to the first section unless another one is chosen, and pages cannot be made private at the top level. Guests add pages inside the pages shared with them.
- Private pages that already exist stay private and can still be edited. Their owners can move them to the workspace. Administrators do not get to see them.
- A page inside another one can still be limited to chosen people.

## Favorites

A favorite with pages inside it can be unfolded in the sidebar, like in the workspace list. An administrator can turn that off for the whole workspace in **Workspace settings**.

## Archive

Archive a page to keep it without having it around. It can still be opened, searched and exported, but not changed, and it leaves the sidebar, favorites, databases and public links. The pages inside it go along. **Archive** in the sidebar lists everything, and **Restore** puts a page back in its place.

When only a page inside another one is archived, the archive shows the pages above it as empty, read-only copies, so that the hierarchy stays the same. An administrator can turn that off in **Workspace settings**; archived pages are then listed without their parents.

Unlike the trash, the archive is never emptied by itself. Moving a page to the trash takes the archived pages inside it along.

## Index pages

An index page shows the tree of the pages inside it instead of a text, and keeps it up to date. Choose **Turn into index page** in the menu of a page. Everybody sees only the pages they can open, also on a public link.

The text of the page is removed. It stays in the version history: **Restore this version** there brings it back and makes the page a normal one again. **Turn into normal page** in the menu gives you an empty page instead. The pages inside are never touched.

## Links

Click a link in a page to open it. Other pages of the workspace open in the same tab, everything else in a new one. Hold Ctrl (⌘ on a Mac) to open a page in a new tab too. To change or remove a link, select its text and choose **Link** in the toolbar.

## Find in a page

Press Ctrl+F (⌘F on a Mac), or choose **Find in page** in the menu of the page. It looks in the title, the text, databases and closed toggles, and ignores case and accents. Enter goes to the next match, Shift+Enter to the previous one.

## Drawings

Type `/drawing` to draw with [Excalidraw](https://excalidraw.com) on the whole screen. **Done** saves the drawing, and the page shows it as a picture that only **Edit drawing** opens for changes. If two people change the same drawing at once, both versions are kept.

## Install it as an app

Mindframe can be installed from the browser, so that it opens in a window of its own and has an icon among the other apps. The app has the name of the workspace.

- **Chrome and Edge:** the install button in the address bar, or **Install app** in the menu on Android
- **Safari on iPhone and iPad:** **Share, Add to Home Screen**
- **Safari on a Mac:** **File, Add to Dock**

Browsers only offer this when Mindframe is reached over HTTPS (or on `localhost`). The app needs a connection: pages cannot be read or edited offline.
