import { useMutation, useQuery } from "@tanstack/react-query";
import { Database, FileText, FileUp, Folder, LayoutTemplate, Lock, PanelLeft } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useCreatePage, useImport } from "../lib/actions.ts";
import { api, queryClient, type Outputs } from "../lib/api.ts";
import { timeAgo, titleOf } from "../lib/format.ts";
import { useCanAddPages, useMe, useMembers, usePlaces } from "../lib/session.tsx";
import { sidebarOpen } from "../lib/store.ts";
import { Confirm, IconButton, Menu, MenuItem, MenuTitle, PageIcon } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

export function Screen({ title, children }: { title: string; children: ReactNode }) {
  const open = sidebarOpen.use();
  useEffect(() => void (document.title = `${title} | Mindframe`), [title]);
  return (
    <main>
      <header className="topbar">{!open && <IconButton label="Open sidebar" onClick={() => sidebarOpen.set(true)}><PanelLeft size={17} /></IconButton>}</header>
      <div className="scroll">{children}</div>
    </main>
  );
}

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
};

export function Home() {
  const me = useMe();
  const create = useCreatePage();
  const importFiles = useImport();
  const canAdd = useCanAddPages();
  const places = usePlaces();
  const { data: recent } = useQuery({ ...api.pages.recent.queryOptions(), staleTime: 0 });
  return (
    <Screen title="Home">
      <div className="home">
        <h1>{greeting()}, {me.name.split(" ")[0]}</h1>
        {canAdd && <div className="starters">
          <button type="button" className="button primary" onClick={() => create.mutate({})}><FileText size={16} />New page</button>
          <button type="button" className="button" onClick={() => create.mutate({ kind: "database" })}><Database size={16} />New database</button>
          <Link className="button" to="/templates"><LayoutTemplate size={16} />Use a template</Link>
          <Menu trigger={<button type="button" className="button"><FileUp size={16} />Import</button>}>
            <MenuTitle>Import Markdown or CSV into</MenuTitle>
            {places.map((place) => (
              <MenuItem key={place.id} icon={place.id === "private" ? <Lock size={16} /> : <Folder size={16} />} onSelect={() => importFiles({ section: place.id })}>{place.name}</MenuItem>
            ))}
          </Menu>
        </div>}
        <h2>Recently opened</h2>
        {recent?.length === 0 && <p className="hint">Open a page from the sidebar and it will be listed here next time.</p>}
        <div className="recent">
          {recent?.map((page) => (
            <Link key={page.id} to={`/p/${page.id}`}>
              <PageIcon page={page} size={18} />
              <span className="text">{titleOf(page)}</span>
              <time>{timeAgo(page.visitedAt)}</time>
            </Link>
          ))}
        </div>
      </div>
    </Screen>
  );
}

export function TemplatesScreen() {
  const me = useMe();
  const canAdd = useCanAddPages();
  const { data: templates } = useQuery({ ...api.pages.templates.queryOptions(), staleTime: 0 });
  const create = useCreatePage();
  const trash = useMutation(api.pages.trash.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.pages.templates.queryKey() }) }));
  return (
    <Screen title="Templates">
      <div className="plain">
        <h1>Templates</h1>
        <p>Start a page from a shared example. To add one, open a page and choose “Save as template” from its menu.</p>
        {templates?.length === 0 && <div className="empty"><strong>No templates yet</strong>Meeting notes and project briefs are good first ones.</div>}
        <ul className="rows">
          {templates?.map((template) => (
            <li key={template.id}>
              <PageIcon page={template} size={20} />
              <Link className="main" to={`/p/${template.id}`}>{titleOf(template)}</Link>
              {canAdd && <button type="button" className="button" disabled={create.isPending} onClick={() => create.mutate({ templateId: template.id })}>Use</button>}
              {me.role !== "guest" && <button type="button" className="button quiet danger" onClick={() => trash.mutate({ id: template.id })}>Remove</button>}
            </li>
          ))}
        </ul>
      </div>
    </Screen>
  );
}

export function TrashScreen() {
  const { data: pages } = useQuery({ ...api.pages.trashed.queryOptions(), staleTime: 0 });
  const { byId } = useMembers();
  const [doomed, setDoomed] = useState<Outputs["pages"]["trashed"][number] | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: api.pages.trashed.queryKey() });
  const restore = useMutation(api.pages.restore.mutationOptions({ onSuccess: () => { toast("Page restored"); return refresh(); } }));
  const destroy = useMutation(api.pages.destroy.mutationOptions({ onSuccess: refresh }));
  return (
    <Screen title="Trash">
      <div className="plain">
        <h1>Trash</h1>
        <p>Pages stay here for 30 days, then they are deleted together with everything inside them.</p>
        {pages?.length === 0 && <div className="empty"><strong>The trash is empty</strong></div>}
        <ul className="rows">
          {pages?.map((page) => (
            <li key={page.id}>
              <PageIcon page={page} size={18} />
              <div className="main">
                <span>{titleOf(page)}</span>
                <small>Deleted {timeAgo(page.trashedAt!)} by {byId.get(page.trashedBy ?? "")?.name ?? "a former member"}</small>
              </div>
              <button type="button" className="button" onClick={() => restore.mutate({ id: page.id })}>Restore</button>
              <button type="button" className="button quiet danger" onClick={() => setDoomed(page)}>Delete</button>
            </li>
          ))}
        </ul>
      </div>
      <Confirm open={!!doomed} title={`Delete “${titleOf(doomed)}” for good?`} text="The page, everything inside it and its files will be gone. This cannot be undone." action="Delete for good" onClose={() => setDoomed(null)} onConfirm={() => doomed && destroy.mutate({ id: doomed.id })} />
    </Screen>
  );
}
