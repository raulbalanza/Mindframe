import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Archive, ChevronRight, ChevronsUpDown, CircleUserRound, Database, FileText, FileUp, Home, Inbox, LayoutTemplate, Lock, LogOut, Moon, MoreHorizontal, PanelLeftClose, Plus, Search, Settings, Star, Trash2, Copy, Monitor, Sun, Users,
} from "lucide-react";
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { Link, NavLink, useMatch, useNavigate } from "react-router";
import { atLeast } from "../../../shared/access.ts";
import { byPosition } from "../../../shared/order.ts";
import { useArchivePage, useCreatePage, useDuplicatePage, useImport, useSetFavorite, useTrashPage } from "../lib/actions.ts";
import { api, client, queryClient, type Outputs, type TreePage } from "../lib/api.ts";
import { modifier, titleOf } from "../lib/format.ts";
import { useCanAddPages, useMe, usePrivateSpace, useSections } from "../lib/session.tsx";
import { applyTheme, expandedPages, sidebarOpen, stored, theme, type Theme } from "../lib/store.ts";
import { Avatar, IconButton, Logo, Menu, MenuItem, MenuLine, MenuTitle, PageIcon, Popover } from "../ui/kit.tsx";
import { InboxPanel } from "./inbox.tsx";

const foldedSections = stored<Record<string, boolean>>("sections", {});
/** The id of a section that is open to all members, or one of the lists that every person has. */
type Section = "private" | "shared" | "favorites" | (string & {});

export function Sidebar({ status, onSearch }: { status: Outputs["auth"]["status"]; onSearch: () => void }) {
  const { data: tree } = useQuery(api.pages.tree.queryOptions());
  const { data: favorites } = useQuery(api.pages.favorites.queryOptions());
  const { data: unread } = useQuery(api.notifications.unread.queryOptions());
  const [inbox, setInbox] = useState(false);
  const create = useCreatePage();

  const children = useMemo(() => {
    const map = new Map<string, TreePage[]>();
    for (const page of tree ?? []) {
      const key = page.parentId ?? `section:${page.sectionId ?? page.section}`;
      map.set(key, [...(map.get(key) ?? []), page]);
    }
    for (const list of map.values()) list.sort(byPosition);
    return map;
  }, [tree]);
  const newPage = (section?: Section) => create.mutate({ section });
  const privateSpace = usePrivateSpace();
  const sections = useSections();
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
            {favorites.map((page) => <FavoriteRow key={page.id} page={page} all={status.workspace?.favoriteSubpages === false ? null : children} />)}
          </TreeSection>
        )}
        {sections.map(({ id, name }) => (
          <TreeSection key={id} name={name} id={id} onAdd={() => newPage(id)} drop={id}>
            <Branch pages={children.get(`section:${id}`)} all={children} depth={0} section={id} />
            {tree && !children.get(`section:${id}`) && <p className="tree-empty">Pages here are open to everyone.</p>}
          </TreeSection>
        ))}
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
      <ArchiveLink />
      <NavLink to="/trash" className="nav-item"><Trash2 size={16} />Trash</NavLink>
      <ProfileMenu />
    </nav>
  );
}

/** Everything about the workspace. What is about the person is in the menu at the bottom. */
function WorkspaceMenu({ status }: { status: Outputs["auth"]["status"] }) {
  const admin = useMe().role === "admin";
  const navigate = useNavigate();
  const tab = useMatch("/settings/:tab")?.params.tab;
  const name = (
    <>
      {status.workspace?.icon ? <span style={{ fontSize: 18, overflow: "visible" }}>{status.workspace.icon}</span> : <Logo />}
      <span>{status.workspace?.name}</span>
    </>
  );
  // Only administrators have something to do here.
  if (!admin) return <div className="workspace-button">{name}</div>;
  return (
    <Menu trigger={<button type="button" className={`workspace-button ${tab && tab !== "account" ? "active" : ""}`}>{name}<ChevronsUpDown size={14} /></button>}>
      <MenuItem icon={<Settings size={16} />} onSelect={() => navigate("/settings/workspace")}>Workspace settings</MenuItem>
      <MenuItem icon={<Users size={16} />} onSelect={() => navigate("/settings/members")}>Members and invitations</MenuItem>
    </Menu>
  );
}

/** Pages can be dropped here too. */
function ArchiveLink() {
  const [over, setOver] = useState(false);
  const archive = useArchivePage();
  const canDrop = () => atLeast(dragged?.level, "edit");
  return (
    <NavLink
      to="/archive"
      className="nav-item"
      data-drop={over ? "inside" : undefined}
      onDragOver={(event) => {
        if (!canDrop()) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (dragged && canDrop()) archive(dragged);
      }}
    >
      <Archive size={16} />Archive
    </NavLink>
  );
}

const THEMES: [Theme, string, ReactNode][] = [
  ["system", "Match system", <Monitor size={16} />],
  ["light", "Light", <Sun size={16} />],
  ["dark", "Dark", <Moon size={16} />],
];

/** The signed-in person, with their own settings. */
function ProfileMenu() {
  const me = useMe();
  const navigate = useNavigate();
  const current = theme.use();
  const active = useMatch("/settings/account");
  const logout = async () => {
    const { redirect } = await client.auth.logout.mutate();
    if (redirect) location.href = redirect;
    else {
      queryClient.clear();
      location.href = "/login";
    }
  };
  return (
    <Menu side="top" trigger={
      <button type="button" className={`profile-button ${active ? "active" : ""}`}>
        <Avatar person={me} size={26} />
        <span>{me.name}</span>
        <ChevronsUpDown size={14} />
      </button>
    }>
      {me.email && <MenuTitle>{me.email}</MenuTitle>}
      <MenuItem icon={<CircleUserRound size={16} />} onSelect={() => navigate("/settings/account")}>Your account</MenuItem>
      <MenuLine />
      <MenuTitle>Appearance</MenuTitle>
      {THEMES.map(([value, label, icon]) => (
        <MenuItem key={value} icon={icon} keepOpen checked={current === value} onSelect={() => { theme.set(value); applyTheme(); }}>{label}</MenuItem>
      ))}
      <MenuLine />
      <MenuItem icon={<LogOut size={16} />} onSelect={logout}>Sign out</MenuItem>
    </Menu>
  );
}

function TreeSection({ name, id, onAdd, drop, children }: { name: string; id: string; onAdd?: () => void; drop?: Section; children: ReactNode }) {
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

/** The page that is open. The sidebar is outside the routes, so it has no parameters of its own. */
const useCurrentPage = () => useMatch("/p/:id")?.params.id;

let dragged: TreePage | null = null;

function useMovePage() {
  const { mutate } = useMutation(api.pages.move.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: api.pages.tree.queryKey() }) }));
  return mutate;
}

/** Whether a page is unfolded. With a favorite, that counts for the list below this favorite only. */
function useUnfolded(id: string, favorite?: string) {
  const key = favorite ? `${favorite}/${id}` : id;
  const open = Boolean(expandedPages.use()[key]);
  return [open, (next: boolean) => expandedPages.set((all) => ({ ...all, [key]: next }))] as const;
}

interface BranchProps {
  all: Map<string, TreePage[]>;
  depth: number;
  section: Section;
  /** The favorite this is listed under. */
  favorite?: string;
}

function Branch({ pages, ...place }: BranchProps & { pages: TreePage[] | undefined }) {
  return (
    <>
      {pages?.map((page, index) => <TreeItem key={page.id} page={page} previous={pages[index - 1]} {...place} />)}
    </>
  );
}

type DropPlace = "before" | "inside" | "after";

function TreeItem({ page, previous, all, depth, section, favorite }: BranchProps & { page: TreePage; previous?: TreePage }) {
  const [open, toggle] = useUnfolded(page.id, favorite);
  const below = all.get(page.id);
  const [drop, setDrop] = useState<DropPlace | null>(null);
  const move = useMovePage();
  const create = useCreatePage();
  const current = useCurrentPage();
  const canEdit = atLeast(page.level, "edit");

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
            move({ id: dragged.id, parentId: page.parentId, afterId, ...(page.parentId || section === "shared" || section === "favorites" ? {} : { section }) });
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
      {open && page.kind === "page" && (below ? <Branch pages={below} all={all} depth={depth + 1} section={section} favorite={favorite} /> : <p className="tree-empty" style={{ paddingLeft: 24 + (depth + 1) * 14 }}>No pages inside</p>)}
    </>
  );
}

function PageActions({ page }: { page: TreePage }) {
  const trash = useTrashPage();
  const archive = useArchivePage();
  const duplicate = useDuplicatePage();
  const favorite = useSetFavorite();
  const create = useCreatePage();
  const importFiles = useImport();
  const current = useCurrentPage();
  const canEdit = atLeast(page.level, "edit");
  return (
    <Menu trigger={<button type="button" className="icon-button small" aria-label={`Options for ${titleOf(page)}`}><MoreHorizontal size={16} /></button>}>
      {canEdit && page.kind === "page" && (
        <>
          <MenuItem icon={<FileText size={16} />} onSelect={() => create.mutate({ parentId: page.id, addToParent: true })}>New page inside</MenuItem>
          <MenuItem icon={<Database size={16} />} onSelect={() => create.mutate({ parentId: page.id, kind: "database", addToParent: true })}>New database inside</MenuItem>
          <MenuItem icon={<FileUp size={16} />} onSelect={() => importFiles({ parentId: page.id })}>Import into this page</MenuItem>
          <MenuLine />
        </>
      )}
      <MenuItem icon={<Star size={16} />} onSelect={() => favorite.mutate({ id: page.id, favorite: true })}>Add to favorites</MenuItem>
      <MenuItem icon={<Copy size={16} />} onSelect={() => duplicate.mutate({ id: page.id })}>Duplicate</MenuItem>
      {canEdit && (
        <>
          <MenuLine />
          <MenuItem icon={<Archive size={16} />} onSelect={() => archive(page)}>Archive</MenuItem>
          <MenuItem danger icon={<Trash2 size={16} />} onSelect={() => trash(page, current === page.id ? "/" : undefined)}>Move to trash</MenuItem>
        </>
      )}
    </Menu>
  );
}

/** With "all", a favorite can be unfolded to browse the pages inside it. */
function FavoriteRow({ page, all }: { page: Outputs["pages"]["favorites"][number]; all: Map<string, TreePage[]> | null }) {
  const current = useCurrentPage();
  const favorite = useSetFavorite();
  const [open, toggle] = useUnfolded(page.id, page.id);
  const below = all?.get(page.id);
  return (
    <>
      <div className={`tree-row ${current === page.id ? "active" : ""}`} style={{ paddingLeft: all ? 2 : 8 }}>
        {below ? (
          <button type="button" className="twist" aria-label={open ? "Collapse" : "Expand"} aria-expanded={open} onClick={() => toggle(!open)}><ChevronRight size={14} /></button>
        ) : all && <span className="twist" />}
        <Link to={`/p/${page.id}`} aria-current={current === page.id ? "page" : undefined}><PageIcon page={page} /><span>{titleOf(page)}</span></Link>
        <span className="tools"><IconButton label="Remove from favorites" className="small on" onClick={() => favorite.mutate({ id: page.id, favorite: false })}><Star size={14} fill="currentColor" /></IconButton></span>
      </div>
      {all && below && open && <Branch pages={below} all={all} depth={1} section="favorites" favorite={page.id} />}
    </>
  );
}
