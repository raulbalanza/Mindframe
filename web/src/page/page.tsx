import { useMutation, useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import {
  Archive, Copy, Download, FileStack, FolderInput, History, ImageIcon, Link2, ListTree, Lock, LockOpen, MessageSquare, MoreHorizontal, PanelLeft, SmilePlus, TextSearch, Star, Trash2, X, Maximize2,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { atLeast } from "../../../shared/access.ts";
import { COLORS } from "../../../shared/colors.ts";
import { DocScopeContext } from "../editor/context.tsx";
import { LiveDocument, type Connection, type Presence } from "../editor/editor.tsx";
import type { Anchor } from "../editor/comments.ts";
import { addFiles, pastedFiles } from "../editor/files.ts";
import { RowProperties } from "../database/properties.tsx";
import { useArchivePage, useDuplicatePage, useSetFavorite, useTrashPage, useUnarchivePage, useUpdatePage } from "../lib/actions.ts";
import { api, errorCode, errorText, queryClient, uploadFile, type PageData } from "../lib/api.ts";
import { modifier, timeAgo, titleOf } from "../lib/format.ts";
import { useMe, useMembers } from "../lib/session.tsx";
import { sidebarOpen } from "../lib/store.ts";
import { MovePage } from "../shell/search.tsx";
import { Avatar, Confirm, copyText, EmojiPicker, Hint, IconButton, Menu, MenuItem, MenuLine, PageIcon, Popover, Switch } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import { CommentPanel, type CommentDraft } from "./comments.tsx";
import { FindInPage } from "./find.tsx";
import { HistoryDialog } from "./history.tsx";
import { LiveIndex } from "./index-tree.tsx";
import { ShareButton } from "./share.tsx";

const FullDatabase = lazy(() => import("../database/full.tsx"));

export function coverStyle(cover: string | null, fileUrl: (id: string) => string = (id) => `/files/${id}`): React.CSSProperties | null {
  if (cover?.startsWith("file:")) return { backgroundImage: `url("${fileUrl(cover.slice(5))}")` };
  const color = COLORS.find((name) => cover === `wash:${name}`);
  return color ? { backgroundColor: `var(--${color === "pine" ? "pine-tint" : `${color}-wash`})` } : null;
}

export function PageScreen() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const peek = params.get("peek");
  const closePeek = useCallback(() => setParams((current) => { current.delete("peek"); return current; }), [setParams]);
  if (!id) return null;
  return (
    <>
      <main>
        <PageView key={id} id={id} />
      </main>
      {peek && (
        <aside className="peek" aria-label="Open row">
          <PageView key={peek} id={peek} onClose={closePeek} />
        </aside>
      )}
    </>
  );
}

export function PageView({ id, onClose }: { id: string; onClose?: () => void }) {
  const { data: page, error } = useQuery(api.pages.get.queryOptions({ id }));
  const { mutate: visit } = useMutation(api.pages.visit.mutationOptions({ meta: { quiet: true } }));
  const loaded = page?.id;
  useEffect(() => {
    if (loaded && !page.trashed) visit({ id: loaded });
  }, [loaded]);
  useEffect(() => {
    if (page && !onClose) document.title = `${titleOf(page)} | Mindframe`;
  }, [page?.title, onClose]);

  if (error && (!page || errorCode(error) === "NOT_FOUND")) {
    return (
      <>
        <header className="topbar">
          <SidebarToggle />
          {onClose && <IconButton label="Close" onClick={onClose}><X size={17} /></IconButton>}
        </header>
        <div className="plain">
          <h1>{errorCode(error) === "NOT_FOUND" ? "This page is out of reach" : "The page did not load"}</h1>
          <p>{errorCode(error) === "NOT_FOUND" ? "It was deleted, or it has not been shared with you. If somebody sent you the link, ask them to share the page." : errorText(error)}</p>
          <Link className="button" to="/">Go to the start page</Link>
        </div>
      </>
    );
  }
  if (!page) return <div className="center"><div className="spinner" /></div>;
  return <LoadedPage page={page} onClose={onClose} />;
}

function SidebarToggle() {
  const open = sidebarOpen.use();
  if (open) return null;
  return <IconButton label="Open sidebar" keys="⌘ \" onClick={() => sidebarOpen.set(true)}><PanelLeft size={17} /></IconButton>;
}

function LoadedPage({ page, onClose }: { page: PageData; onClose?: () => void }) {
  const me = useMe();
  const { byId } = useMembers();
  const update = useUpdatePage(page.id);
  const readOnly = page.trashed || !!page.archived;
  const canEdit = atLeast(page.level, "edit") && !readOnly;
  const editable = canEdit && !page.locked;
  const canComment = atLeast(page.level, "comment") && !readOnly;
  const [params, setParams] = useSearchParams();
  const wantedThread = params.get("thread");
  const [panel, setPanel] = useState(!!wantedThread && !onClose);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [activeThread, setActiveThread] = useState<string | null>(wantedThread);
  const [people, setPeople] = useState<Presence[]>([]);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [history, setHistory] = useState(false);
  const editor = useRef<Editor | null>(null);
  const find = useRef<() => void>(null);
  const { data: threads } = useQuery({ ...api.comments.list.queryOptions({ pageId: page.id }), enabled: !page.trashed });

  useEffect(() => {
    if (!wantedThread || onClose) return;
    setPanel(true);
    setActiveThread(wantedThread);
    setParams((current) => { current.delete("thread"); return current; }, { replace: true });
  }, [wantedThread]);

  const anchored = useMemo(
    () => [
      ...(threads ?? []).filter((thread) => thread.anchor && !thread.resolvedAt).map((thread) => ({ id: thread.id, anchor: thread.anchor as unknown as Anchor })),
      ...(draft?.anchor ? [{ id: "draft", anchor: draft.anchor }] : []),
    ],
    [threads, draft],
  );
  const openThreads = threads?.filter((thread) => !thread.resolvedAt).length ?? 0;
  // Only a text can have changes that are not saved yet.
  const offline = connection === "offline" && !page.isIndex;
  const others = people.filter((person) => person.id !== me.id);
  const scope = useMemo(() => ({ pageId: page.id, editable }), [page.id, editable]);
  const cover = coverStyle(page.cover);

  const openThread = (thread: string) => {
    setActiveThread(thread);
    setPanel(true);
  };

  return (
    <DocScopeContext value={scope}>
      <header className="topbar">
        {onClose ? (
          <>
            <IconButton label="Close" onClick={onClose}><X size={17} /></IconButton>
            <Hint label="Open as full page">
              <Link className="icon-button" to={`/p/${page.id}`} aria-label="Open as full page"><Maximize2 size={15} /></Link>
            </Hint>
          </>
        ) : (
          <SidebarToggle />
        )}
        <Breadcrumb page={page} />
        {offline && <span className="saved">Offline. Keep this tab open to save your changes.</span>}
        {!offline && <span className="saved" title={byId.get(page.updatedBy ?? "")?.name}>Edited {timeAgo(page.updatedAt)}</span>}
        {others.length > 0 && (
          <span className="avatars">
            {others.slice(0, 4).map((person) => (
              <Hint key={person.id} label={`${person.name} is here`}>
                <span><Avatar person={byId.get(person.id) ?? { ...person, avatarFileId: null }} size={24} /></span>
              </Hint>
            ))}
          </span>
        )}
        {!readOnly && <ShareButton page={page} />}
        {!page.trashed && (
          <button type="button" className={`button quiet ${panel ? "active" : ""}`} aria-label="Comments" aria-pressed={panel} onClick={() => setPanel(!panel)}>
            <MessageSquare size={16} />
            {openThreads > 0 && openThreads}
          </button>
        )}
        {!readOnly && <FavoriteButton page={page} />}
        <PageMenu page={page} canEdit={canEdit} update={update} onFind={() => find.current?.()} onHistory={() => setHistory(true)} onClose={onClose} />
      </header>
      {page.trashed ? <TrashBanner page={page} /> : page.archived && <ArchiveBanner page={page} archived={page.archived} />}
      <div className="page-frame">
        <div className="scroll">
          <FindInPage ref={find} />
          {cover && <CoverImage page={page} style={cover} editable={editable} onChange={(next) => update({ cover: next })} />}
          <article className={`page ${page.fullWidth || page.kind === "database" ? "wide" : ""} ${page.smallText ? "small-text" : ""} ${cover ? "with-cover" : ""}`}>
            <PageHeader page={page} editable={editable} update={update} onEnter={() => editor.current?.commands.focus("start")} onFiles={(files) => editor.current && void addFiles(editor.current, page.id, files, "start")} />
            {page.row && <RowProperties page={page} editable={editable} />}
            {page.kind === "database" ? (
              <Suspense fallback={<div className="spinner" />}>
                <FullDatabase id={page.id} />
              </Suspense>
            ) : page.trashed ? (
              <p className="hint">Restore this page to read it.</p>
            ) : page.isIndex ? (
              <LiveIndex id={page.id} editable={editable} />
            ) : (
              <LiveDocument
                pageId={page.id}
                editable={editable}
                canComment={canComment}
                threads={anchored}
                activeThread={draft ? "draft" : panel ? activeThread : null}
                onOpenThread={openThread}
                onComment={(next) => {
                  setDraft(next);
                  setPanel(true);
                }}
                onPresence={setPeople}
                onConnection={setConnection}
                onEditor={(next) => (editor.current = next)}
                placeholder={<div className="document-loading" aria-label="Loading"><i /><i /><i /></div>}
              />
            )}
            {page.backlinks.length > 0 && (
              <footer className="backlinks">
                <h2>Linked from</h2>
                {page.backlinks.map((link) => (
                  <Link key={link.id} to={`/p/${link.id}`}>
                    <PageIcon page={link} />
                    <span>{titleOf(link)}</span>
                  </Link>
                ))}
              </footer>
            )}
          </article>
        </div>
        {panel && !page.trashed && (
          <CommentPanel
            page={page.archived ? { ...page, level: "view" } : page}
            threads={threads ?? []}
            canComment={canComment}
            draft={draft}
            onDraftDone={(created) => {
              setDraft(null);
              if (created) setActiveThread(created);
            }}
            active={activeThread}
            onActivate={setActiveThread}
            onClose={() => {
              setPanel(false);
              setDraft(null);
            }}
          />
        )}
      </div>
      {history && <HistoryDialog page={page} canRestore={editable} onClose={() => setHistory(false)} />}
    </DocScopeContext>
  );
}

function Breadcrumb({ page }: { page: PageData }) {
  const { data: status } = useQuery(api.auth.status.queryOptions());
  const inArchive = !!page.archived && !page.trashed;
  // In the archive, the pages above that are not archived are its own empty copies, or left out.
  const above = inArchive && !status?.workspace?.archiveHierarchy ? page.breadcrumb.filter((entry) => entry.archived) : page.breadcrumb;
  const trail = above.length > 3 ? [above[0]!, null, ...above.slice(-2)] : above;
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {inArchive && (
        <>
          <Link to="/archive"><Archive size={15} /><span className="text">Archive</span></Link>
          <span className="slash">/</span>
        </>
      )}
      {trail.map((entry, index) =>
        entry ? (
          <span key={entry.id} style={{ display: "contents" }}>
            <Link to={inArchive && !entry.archived ? `/archive/${entry.id}` : `/p/${entry.id}`}>
              <PageIcon page={entry} size={15} />
              <span className="text">{titleOf(entry)}</span>
            </Link>
            <span className="slash">/</span>
          </span>
        ) : (
          <span key={index} style={{ display: "contents" }}>
            <span>…</span>
            <span className="slash">/</span>
          </span>
        ),
      )}
      <span>
        <PageIcon page={page} size={15} />
        <span className="text">{titleOf(page)}</span>
        {page.locked && <Lock size={13} aria-label="Locked" />}
      </span>
    </nav>
  );
}

function FavoriteButton({ page }: { page: PageData }) {
  const favorite = useSetFavorite();
  return (
    <IconButton label={page.favorite ? "Remove from favorites" : "Add to favorites"} className={page.favorite ? "on" : ""} aria-pressed={page.favorite} onClick={() => favorite.mutate({ id: page.id, favorite: !page.favorite })}>
      <Star size={16} fill={page.favorite ? "currentColor" : "none"} />
    </IconButton>
  );
}

function PageMenu({ page, canEdit, update, onFind, onHistory, onClose }: { page: PageData; canEdit: boolean; update: ReturnType<typeof useUpdatePage>; onFind: () => void; onHistory: () => void; onClose?: () => void }) {
  const me = useMe();
  const trash = useTrashPage();
  const archive = useArchivePage();
  const duplicate = useDuplicatePage();
  const [moving, setMoving] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const setIndex = useMutation(
    api.pages.setIndex.mutationOptions({
      onSuccess: async (_done, { isIndex }) => {
        await queryClient.invalidateQueries({ queryKey: api.pages.get.queryKey({ id: page.id }) });
        if (!isIndex) toast("This is a normal page again. The text from before is in the version history.");
      },
    }),
  );
  const finding = useRef(false);
  const saveTemplate = useMutation(api.pages.saveAsTemplate.mutationOptions({ onSuccess: () => toast("Saved to the workspace templates") }));
  if (page.trashed) return null;
  const setting = (label: string, key: "fullWidth" | "smallText") => (
    <div className="menu-item" onClick={() => update({ [key]: !page[key] })}>
      <span className="grow">{label}</span>
      <Switch label={label} checked={page[key]} onChange={() => {}} />
    </div>
  );
  return (
    <>
      <Menu align="end" onCloseAutoFocus={(event) => {
        if (!finding.current) return;
        // Not back to the button, but into the search.
        finding.current = false;
        event.preventDefault();
        onFind();
      }} trigger={<button type="button" className="icon-button" aria-label="Page options"><MoreHorizontal size={18} /></button>}>
        {canEdit && page.kind === "page" && setting("Full width", "fullWidth")}
        {canEdit && page.kind === "page" && setting("Small text", "smallText")}
        {canEdit && page.kind === "page" && <MenuLine />}
        <MenuItem icon={<TextSearch size={16} />} end={`${modifier}F`} onSelect={() => (finding.current = true)}>Find in page</MenuItem>
        <MenuItem icon={<Link2 size={16} />} onSelect={async () => { if (await copyText(`${location.origin}/p/${page.id}`)) toast("Link copied"); }}>Copy link</MenuItem>
        {!page.archived && <MenuItem icon={<Copy size={16} />} onSelect={() => duplicate.mutate({ id: page.id })}>Duplicate</MenuItem>}
        {canEdit && <MenuItem icon={<FolderInput size={16} />} onSelect={() => setMoving(true)}>Move to…</MenuItem>}
        {me.role !== "guest" && !page.archived && <MenuItem icon={<FileStack size={16} />} onSelect={() => saveTemplate.mutate({ id: page.id })}>Save as template</MenuItem>}
        <MenuItem icon={<Download size={16} />} onSelect={() => (location.href = `/export/${page.id}`)}>Export</MenuItem>
        <MenuLine />
        {page.kind === "page" && <MenuItem icon={<History size={16} />} onSelect={onHistory}>Version history</MenuItem>}
        {canEdit && !page.locked && page.kind === "page" && <MenuItem icon={<ListTree size={16} />} onSelect={() => (page.isIndex ? setIndex.mutate({ id: page.id, isIndex: false }) : setIndexing(true))}>{page.isIndex ? "Turn into normal page" : "Turn into index page"}</MenuItem>}
        {canEdit && <MenuItem icon={page.locked ? <LockOpen size={16} /> : <Lock size={16} />} onSelect={() => update({ locked: !page.locked })}>{page.locked ? "Unlock page" : "Lock page"}</MenuItem>}
        {canEdit && (
          <>
            <MenuLine />
            {!page.isTemplate && <MenuItem icon={<Archive size={16} />} onSelect={() => archive(page)}>Archive</MenuItem>}
            <MenuItem danger icon={<Trash2 size={16} />} onSelect={() => { trash(page, onClose ? undefined : page.parentId && page.breadcrumb.length ? `/p/${page.parentId}` : "/"); onClose?.(); }}>Move to trash</MenuItem>
          </>
        )}
      </Menu>
      {moving && <MovePage page={page} onClose={() => setMoving(false)} />}
      <Confirm
        open={indexing}
        title={`Turn “${titleOf(page)}” into an index page?`}
        text="Its text is removed, and the page shows a tree of the pages inside it instead. You can get the text back from the version history."
        action="Turn into index page"
        onConfirm={() => setIndex.mutate({ id: page.id, isIndex: true })}
        onClose={() => setIndexing(false)}
      />
    </>
  );
}

function ArchiveBanner({ page, archived }: { page: PageData; archived: NonNullable<PageData["archived"]> }) {
  const { byId } = useMembers();
  const restore = useUnarchivePage();
  const trash = useTrashPage();
  const by = byId.get(archived.by ?? "")?.name;
  return (
    <div className="banner calm">
      <span>
        Archived {timeAgo(archived.at)}{by && ` by ${by}`}. It can be read, but not changed.
        {archived.first && (archived.first.title === null ? " To restore it, a page above it has to be restored first." : <> To restore it, restore <Link to={`/p/${archived.first.id}`}>{titleOf({ title: archived.first.title })}</Link> first.</>)}
      </span>
      {atLeast(page.level, "edit") && !archived.first && (
        <>
          <button type="button" className="button" disabled={restore.isPending} onClick={() => restore.mutate({ id: page.id })}>Restore</button>
          <button type="button" className="button quiet" onClick={() => trash(page, "/archive")}>Move to trash</button>
        </>
      )}
    </div>
  );
}

function TrashBanner({ page }: { page: PageData }) {
  const navigate = useNavigate();
  const restore = useMutation(api.pages.restore.mutationOptions());
  const destroy = useMutation(api.pages.destroy.mutationOptions({ onSuccess: () => navigate("/trash") }));
  return (
    <div className="banner">
      This page is in the trash.
      {atLeast(page.level, "edit") && <button className="button" onClick={() => restore.mutate({ id: page.id })}>Restore</button>}
      {atLeast(page.level, "full") && <button className="button danger" onClick={() => destroy.mutate({ id: page.id })}>Delete for good</button>}
    </div>
  );
}

function PageHeader({ page, editable, update, onEnter, onFiles }: { page: PageData; editable: boolean; update: ReturnType<typeof useUpdatePage>; onEnter: () => void; onFiles: (files: File[]) => void }) {
  const [picking, setPicking] = useState(false);
  const icon = page.icon && (
    <button type="button" className="big-icon" disabled={!editable} aria-label="Change icon">{page.icon}</button>
  );
  const picker = (trigger: React.ReactNode) => (
    <Popover className="" open={picking} onOpenChange={setPicking} trigger={trigger}>
      <EmojiPicker onPick={(emoji) => { update({ icon: emoji }); setPicking(false); }} onRemove={page.icon ? () => { update({ icon: null }); setPicking(false); } : undefined} />
    </Popover>
  );
  return (
    <header className="page-header">
      {icon && (editable ? picker(icon) : icon)}
      {editable && (
        <div className="page-tools">
          {!page.icon && picker(<button type="button" className="button quiet"><SmilePlus size={15} />Add icon</button>)}
          {!page.cover && <button type="button" className="button quiet" onClick={() => update({ cover: `wash:${COLORS[Math.floor(Math.random() * COLORS.length)]!}` })}><ImageIcon size={15} />Add cover</button>}
        </div>
      )}
      <Title page={page} editable={editable} onChange={(title) => update({ title })} onEnter={onEnter} onFiles={onFiles} />
    </header>
  );
}

function Title({ page, editable, onChange, onEnter, onFiles }: { page: PageData; editable: boolean; onChange: (title: string) => void; onEnter: () => void; onFiles: (files: File[]) => void }) {
  const [draft, setDraft] = useState(page.title);
  const field = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number>(undefined);
  const latest = useRef({ draft, saved: page.title, onChange });
  latest.current = { draft, saved: latest.current.saved, onChange };

  // Take over what others typed, unless this person is in the middle of typing.
  useEffect(() => {
    if (timer.current === undefined) {
      setDraft(page.title);
      latest.current.saved = page.title;
    }
  }, [page.title]);
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    const fit = () => {
      element.style.height = "0";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, [draft]);
  const save = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const { draft: text, saved, onChange: commit } = latest.current;
    if (text !== saved) {
      latest.current.saved = text;
      commit(text);
    }
  };
  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);
  // A new page starts with its title.
  useEffect(() => {
    if (editable && !page.title) field.current?.focus();
  }, []);

  if (!editable) return <h1 className="title">{titleOf(page)}</h1>;
  return (
    <h1 className="title">
      <textarea
        ref={field}
        rows={1}
        maxLength={1000}
        placeholder="Untitled"
        aria-label="Title"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value.replace(/\n/g, " "));
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(save, 350);
        }}
        onBlur={save}
        onPaste={(event) => {
          // A new page starts in its title, so this is where a first image is often pasted.
          const files = pastedFiles(event.clipboardData);
          if (!files.length) return;
          event.preventDefault();
          onFiles(files);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || (event.key === "ArrowDown" && event.currentTarget.selectionEnd === draft.length)) {
            event.preventDefault();
            save();
            onEnter();
          }
        }}
      />
    </h1>
  );
}

function CoverImage({ page, style, editable, onChange }: { page: PageData; style: React.CSSProperties; editable: boolean; onChange: (cover: string | null) => void }) {
  const upload = useMutation({
    mutationFn: (file: File) => uploadFile(file, page.id),
    onSuccess: ({ id }) => onChange(`file:${id}`),
    onError: (error) => toast(error.message, { bad: true }),
    meta: { quiet: true },
  });
  return (
    <div className="cover" style={style}>
      {editable && (
        <Popover align="end" trigger={<button type="button" className="button">Change cover</button>}>
          <div style={{ display: "grid", gap: 12, width: 250 }}>
            <div className="swatches">
              {COLORS.map((color) => (
                <button key={color} type="button" className="swatch" data-wash={color} aria-label={color} aria-pressed={page.cover === `wash:${color}`} onClick={() => onChange(`wash:${color}`)} />
              ))}
            </div>
            <label className="button">
              {upload.isPending ? "Uploading…" : "Upload an image"}
              <input type="file" accept="image/*" className="sr-only" onChange={(event) => event.target.files?.[0] && upload.mutate(event.target.files[0])} />
            </label>
            <button type="button" className="button danger" onClick={() => onChange(null)}>Remove cover</button>
          </div>
        </Popover>
      )}
    </div>
  );
}
