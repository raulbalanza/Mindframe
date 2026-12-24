import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ChevronRight, Database, FileText, FileUp, FolderInput, Home, Inbox, LayoutTemplate, Lock, LogOut, Moon, MoreHorizontal, PanelLeftClose, Plus, Search, Settings, Star, Trash2, Copy, Monitor, Sun, UserPlus,
} from "lucide-react";
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router";
import { atLeast } from "../../../shared/access.ts";
import { byPosition } from "../../../shared/order.ts";
import { useCreatePage, useDuplicatePage, useImport, useSetFavorite, useTrashPage } from "../lib/actions.ts";
import { api, client, queryClient, type Outputs, type TreePage } from "../lib/api.ts";
import { modifier, titleOf } from "../lib/format.ts";
import { useCanAddPages, useMe, usePrivateSpace } from "../lib/session.tsx";
import { applyTheme, expandedPages, sidebarOpen, stored, theme, type Theme } from "../lib/store.ts";
import { Avatar, IconButton, Logo, Menu, MenuItem, MenuLine, MenuTitle, PageIcon, Popover } from "../ui/kit.tsx";
import { InboxPanel } from "./inbox.tsx";

const foldedSections = stored<Record<string, boolean>>("sections", {});
type Section = "workspace" | "private" | "shared";

export function Sidebar({ status, onSearch }: { status: Outputs["auth"]["status"]; onSearch: () => void }) {
  const me = useMe();
  const { data: tree } = useQuery(api.pages.tree.queryOptions());
  const { data: favorites } = useQuery(api.pages.favorites.queryOptions());
  const { data: unread } = useQuery(api.notifications.unread.queryOptions());
  const [inbox, setInbox] = useState(false);
  const create = useCreatePage();

  const children = useMemo(() => {
    const map = new Map<string, TreePage[]>();
    for (const page of tree ?? []) {
      const key = page.parentId ?? `section:${page.section}`;
      map.set(key, [...(map.get(key) ?? []), page]);
    }
    for (const list of map.values()) list.sort(byPosition);
    return map;
  }, [tree]);
  const newPage = (section?: "workspace" | "private") => create.mutate({ section });
  const privateSpace = usePrivateSpace();
  const canAdd = useCanAddPages();
  const ownPages = children.get("section:private");

  return (
    <nav className="sidebar" aria-label="Sidebar">
      <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
        <WorkspaceMenu status={status} />
        <IconButton label="Close sidebar" keys={`${modifier}\\`} onClick={() => sidebarOpen.set(false)}><PanelLeftClose size={17} /></IconButton>
        {canAdd && <IconButton label={privateSpace ? "New private page" : "New page"} onClick={() => newPage()}><Plus size={18} /></IconButton>}
      </div>
      <button type="button" className="nav-item" onClick={onSearch}><Search size={16} />Search<kbd>{modifier}K</kbd></button>
      <NavLink to="/" end className="nav-item"><Home size={16} />Home</NavLink>
      <Popover open={inbox} onOpenChange={setInbox} className="inbox" trigger={
        <button type="button" className="nav-item"><Inbox size={16} />Inbox{!!unread && <span className="badge" aria-label={`${unread} unread`}>{unread > 99 ? "99+" : unread}</span>}</button>
      }>
        <InboxPanel onOpen={() => setInbox(false)} />
      </Popover>

      <div className="tree">
        {!!favorites?.length && (
          <TreeSection name="Favorites" id="favorites">
            {favorites.map((page) => <FavoriteRow key={page.id} page={page} />)}
          </TreeSection>
        )}
        {me.role !== "guest" && (
          <TreeSection name="Workspace" id="workspace" onAdd={() => newPage("workspace")} drop="workspace">
            <Branch pages={children.get("section:workspace")} all={children} depth={0} section="workspace" />
            {tree && !children.get("section:workspace") && <p className="tree-empty">Pages here are open to everyone.</p>}
          </TreeSection>
        )}
        {children.get("section:shared") && (
          <TreeSection name="Shared with me" id="shared">
            <Branch pages={children.get("section:shared")} all={children} depth={0} section="shared" />
          </TreeSection>
        )}
        {/* Pages from before private pages were turned off stay within reach. */}
        {(privateSpace || ownPages) && (
          <TreeSection name="Private" id="private" {...(privateSpace && { onAdd: () => newPage("private"), drop: "private" })}>
            <Branch pages={ownPages} all={children} depth={0} section="private" />
            {tree && !ownPages && <p className="tree-empty">Pages here are yours alone.</p>}
          </TreeSection>
        )}
      </div>

      <NavLink to="/templates" className="nav-item"><LayoutTemplate size={16} />Templates</NavLink>
      <NavLink to="/trash" className="nav-item"><Trash2 size={16} />Trash</NavLink>
      <NavLink to="/settings" className="nav-item"><Settings size={16} />Settings</NavLink>
    </nav>
  );
}

function WorkspaceMenu({ status }: { status: Outputs["auth"]["status"] }) {
  const me = useMe();
  const navigate = useNavigate();
  const importFiles = useImport();
  const canAdd = useCanAddPages();
  const current = theme.use();
  const logout = async () => {
    const { redirect } = await client.auth.logout.mutate();
    if (redirect) location.href = redirect;
    else {
      queryClient.clear();
      location.href = "/login";
    }
  };
  const themes: [Theme, string, ReactNode][] = [
    ["system", "Match system", <Monitor size={16} />],
    ["light", "Light", <Sun size={16} />],
    ["dark", "Dark", <Moon size={16} />],
  ];
  return (
    <Menu trigger={
      <button type="button" className="workspace-button">
        {status.workspace?.icon ? <span style={{ fontSize: 18, overflow: "visible" }}>{status.workspace.icon}</span> : <Logo />}
        <span>{status.workspace?.name}</span>
      </button>
    }>
      <div className="menu-item" style={{ cursor: "default" }}>
        <Avatar person={me} size={28} />
        <span className="grow">{me.name}<br /><small className="hint">{me.email}</small></span>
      </div>
      <MenuLine />
      {me.role === "admin" && <MenuItem icon={<UserPlus size={16} />} onSelect={() => navigate("/settings/members")}>Invite people</MenuItem>}
      {canAdd && <MenuItem icon={<FileUp size={16} />} onSelect={() => importFiles(null)}>Import Markdown or CSV</MenuItem>}
      {me.role === "admin" && <MenuItem icon={<FolderInput size={16} />} onSelect={() => navigate("/settings/import")}>Import from Outline</MenuItem>}
      <MenuLine />
      <MenuTitle>Appearance</MenuTitle>
      {themes.map(([value, label, icon]) => (
        <MenuItem key={value} icon={icon} keepOpen checked={current === value} onSelect={() => { theme.set(value); applyTheme(); }}>{label}</MenuItem>
      ))}
      <MenuLine />
      <MenuItem icon={<LogOut size={16} />} onSelect={logout}>Sign out</MenuItem>
    </Menu>
  );
}

function TreeSection({ name, id, onAdd, drop, children }: { name: string; id: string; onAdd?: () => void; drop?: "workspace" | "private"; children: ReactNode }) {
  const folded = foldedSections.use()[id];
  const [over, setOver] = useState(false);
  const move = useMovePage();
  return (
    <section className="tree-section">
      <div
        className="tree-head tree-row"
        data-drop={over ? "inside" : undefined}
        onDragOver={(event) => {
          if (!drop || !dragged) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          if (dragged && drop) move({ id: dragged.id, parentId: null, section: drop, afterId: null });
        }}
      >
        <button type="button" className="name" aria-expanded={!folded} onClick={() => foldedSections.set((current) => ({ ...current, [id]: !folded }))}>{name}</button>
        {onAdd && <IconButton label={`New page in ${name}`} className="small" onClick={onAdd}><Plus size={16} /></IconButton>}
      </div>
      {!folded && children}
    </section>
  );
}

let dragged: TreePage | null = null;

function useMovePage() {
  const { mutate } = useMutation(api.pages.move.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: api.pages.tree.queryKey() }) }));
  return mutate;
}

function Branch({ pages, all, depth, section }: { pages: TreePage[] | undefined; all: Map<string, TreePage[]>; depth: number; section: Section }) {
  return (
    <>
      {pages?.map((page, index) => <TreeItem key={page.id} page={page} previous={pages[index - 1]} all={all} depth={depth} section={section} />)}
    </>
  );
}

type DropPlace = "before" | "inside" | "after";

function TreeItem({ page, previous, all, depth, section }: { page: TreePage; previous?: TreePage; all: Map<string, TreePage[]>; depth: number; section: Section }) {
  const open = Boolean(expandedPages.use()[page.id]);
  const below = all.get(page.id);
  const [drop, setDrop] = useState<DropPlace | null>(null);
  const move = useMovePage();
  const create = useCreatePage();
  const { id: current } = useParams();
  const canEdit = atLeast(page.level, "edit");
  const toggle = (next: boolean) => expandedPages.set((all) => ({ ...all, [page.id]: next }));

  /** A page cannot be dropped into itself or anything below it. */
  const isBelowDragged = () => {
    const contains = (id: string): boolean => id === page.id || (all.get(id) ?? []).some((child) => contains(child.id));
    return !dragged || contains(dragged.id);
  };
  const place = (event: DragEvent): DropPlace => {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const at = (event.clientY - top) / height;
    if (section === "shared" && depth === 0) return "inside";
    return at < 0.27 ? "before" : at > 0.73 ? "after" : "inside";
  };
  return (
    <>
      <div
        className={`tree-row ${current === page.id ? "active" : ""}`}
        style={{ paddingLeft: 2 + depth * 14 }}
        draggable={canEdit}
        data-drop={drop ?? undefined}
        onDragStart={(event) => {
          dragged = page;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", titleOf(page));
        }}
        onDragEnd={() => (dragged = null)}
        onDragOver={(event) => {
          if (isBelowDragged()) return;
          event.preventDefault();
          setDrop(place(event));
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={(event) => {
          event.preventDefault();
          setDrop(null);
          if (!dragged || isBelowDragged()) return;
          const where = place(event);
          if (where === "inside") {
            move({ id: dragged.id, parentId: page.id });
            toggle(true);
          } else {
            const before = previous?.id === dragged.id ? undefined : previous?.id;
            const afterId = where === "after" ? page.id : (before ?? null);
            move({ id: dragged.id, parentId: page.parentId, afterId, ...(page.parentId || section === "shared" ? {} : { section }) });
          }
        }}
      >
        {page.kind === "database" ? <span className="twist" /> : (
          <button type="button" className="twist" aria-label={open ? "Collapse" : "Expand"} aria-expanded={open} style={{ opacity: below ? 1 : 0.35 }} onClick={() => toggle(!open)}><ChevronRight size={14} /></button>
        )}
        <Link to={`/p/${page.id}`} draggable={false} aria-current={current === page.id ? "page" : undefined}>
          <PageIcon page={page} />
          <span>{titleOf(page)}</span>
          {page.restricted && <Lock size={12} aria-label="Restricted" />}
        </Link>
        <span className="tools">
          <PageActions page={page} />
          {canEdit && (
            <IconButton label={page.kind === "database" ? "New row" : "New page inside"} className="small" onClick={() => { create.mutate({ parentId: page.id, addToParent: true }); if (page.kind === "page") toggle(true); }}>
              <Plus size={16} />
            </IconButton>
          )}
        </span>
      </div>
      {open && page.kind === "page" && (below ? <Branch pages={below} all={all} depth={depth + 1} section={section} /> : <p className="tree-empty" style={{ paddingLeft: 24 + (depth + 1) * 14 }}>No pages inside</p>)}
    </>
  );
}

function PageActions({ page }: { page: TreePage }) {
  const trash = useTrashPage();
  const duplicate = useDuplicatePage();
  const favorite = useSetFavorite();
  const create = useCreatePage();
  const importFiles = useImport();
  const { id: current } = useParams();
  const canEdit = atLeast(page.level, "edit");
  return (
    <Menu trigger={<button type="button" className="icon-button small" aria-label={`Options for ${titleOf(page)}`}><MoreHorizontal size={16} /></button>}>
      {canEdit && page.kind === "page" && (
        <>
          <MenuItem icon={<FileText size={16} />} onSelect={() => create.mutate({ parentId: page.id, addToParent: true })}>New page inside</MenuItem>
          <MenuItem icon={<Database size={16} />} onSelect={() => create.mutate({ parentId: page.id, kind: "database", addToParent: true })}>New database inside</MenuItem>
          <MenuItem icon={<FileUp size={16} />} onSelect={() => importFiles(page.id)}>Import into this page</MenuItem>
          <MenuLine />
        </>
      )}
      <MenuItem icon={<Star size={16} />} onSelect={() => favorite.mutate({ id: page.id, favorite: true })}>Add to favorites</MenuItem>
      <MenuItem icon={<Copy size={16} />} onSelect={() => duplicate.mutate({ id: page.id })}>Duplicate</MenuItem>
      {canEdit && (
        <>
          <MenuLine />
          <MenuItem danger icon={<Trash2 size={16} />} onSelect={() => trash(page, current === page.id ? "/" : undefined)}>Move to trash</MenuItem>
        </>
      )}
    </Menu>
  );
}

function FavoriteRow({ page }: { page: Outputs["pages"]["favorites"][number] }) {
  const { id: current } = useParams();
  const favorite = useSetFavorite();
  return (
    <div className={`tree-row ${current === page.id ? "active" : ""}`} style={{ paddingLeft: 8 }}>
      <Link to={`/p/${page.id}`}><PageIcon page={page} /><span>{titleOf(page)}</span></Link>
      <span className="tools"><IconButton label="Remove from favorites" className="small on" onClick={() => favorite.mutate({ id: page.id, favorite: false })}><Star size={14} fill="currentColor" /></IconButton></span>
    </div>
  );
}
