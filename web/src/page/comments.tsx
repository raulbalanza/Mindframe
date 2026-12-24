import { useMutation } from "@tanstack/react-query";
import { Check, MoreHorizontal, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Anchor } from "../editor/comments.ts";
import { api, errorText, queryClient, type Member, type Outputs, type PageData } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { useMe, useMembers } from "../lib/session.tsx";
import { Avatar, IconButton, Menu, MenuItem } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

type Thread = Outputs["comments"]["list"][number];
type Comment = Omit<Thread, "replies">;
export interface CommentDraft {
  anchor: Anchor;
  quote: string;
}

/** Turn @[Name](id) into a highlighted name. */
export function CommentText({ body }: { body: string }) {
  const { byId } = useMembers();
  const parts = body.split(/@\[([^\]]*)\]\(([0-9a-f-]{36})\)/g);
  return (
    <p>
      {parts.map((part, index) => {
        if (index % 3 === 0) return part;
        if (index % 3 === 1) return <span key={index} className="mention user">@{byId.get(parts[index + 1]!)?.name ?? part}</span>;
        return null;
      })}
    </p>
  );
}

function Composer({ placeholder, initial = "", action, autoFocus, onSubmit, onCancel }: { placeholder: string; initial?: string; action: string; autoFocus?: boolean; onSubmit: (body: string) => Promise<unknown>; onCancel?: () => void }) {
  const { active } = useMembers();
  // Names are shown while writing and turned into references when sent.
  const [text, setText] = useState(() => initial.replace(/@\[([^\]]*)\]\([0-9a-f-]{36}\)/g, "@$1"));
  const named = useRef(new Map<string, string>([...initial.matchAll(/@\[([^\]]*)\]\(([0-9a-f-]{36})\)/g)].map((match) => [match[1]!, match[2]!])));
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const query = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1];
  const matches = query === undefined ? [] : active.filter((member) => member.name.toLowerCase().startsWith(query.toLowerCase())).slice(0, 5);

  const mention = (member: Member) => {
    named.current.set(member.name, member.id);
    const start = caret - query!.length;
    const next = `${text.slice(0, start)}${member.name} ${text.slice(caret)}`;
    setText(next);
    const position = start + member.name.length + 1;
    setCaret(position);
    requestAnimationFrame(() => field.current?.setSelectionRange(position, position));
  };
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    // Longest names first, so "Ann" does not match inside "Anna".
    const names = [...named.current].sort((a, b) => b[0].length - a[0].length);
    let body = text;
    names.forEach(([name], index) => (body = body.replaceAll(`@${name}`, `\u0000${index}\u0000`)));
    names.forEach(([name, id], index) => (body = body.replaceAll(`\u0000${index}\u0000`, `@[${name.replace(/[[\]]/g, "")}](${id})`)));
    try {
      await onSubmit(body);
      setText("");
      named.current.clear();
    } catch (error) {
      toast(errorText(error), { bad: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
      <textarea
        ref={field}
        className="input"
        rows={text.includes("\n") || text.length > 60 ? 3 : 1}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setCaret(event.target.selectionStart);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (matches.length && (event.key === "Enter" || event.key === "Tab")) {
            event.preventDefault();
            mention(matches[0]!);
          } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          } else if (event.key === "Escape") onCancel?.();
        }}
      />
      {matches.length > 0 && (
        <div className="menu composer-menu">
          {matches.map((member) => (
            <button key={member.id} type="button" className="menu-item" onMouseDown={(event) => { event.preventDefault(); mention(member); }}>
              <Avatar person={member} size={20} />
              <span className="grow">{member.name}</span>
            </button>
          ))}
        </div>
      )}
      {(text.trim() || onCancel) && (
        <div className="actions">
          {onCancel && <button type="button" className="button quiet" onClick={onCancel}>Cancel</button>}
          <button type="button" className="button primary" disabled={!text.trim() || busy} onClick={submit}>{action}</button>
        </div>
      )}
    </div>
  );
}

function CommentEntry({ comment, page, children }: { comment: Comment; page: PageData; children?: React.ReactNode }) {
  const me = useMe();
  const { byId } = useMembers();
  const [editing, setEditing] = useState(false);
  const refresh = { onSuccess: () => queryClient.invalidateQueries({ queryKey: api.comments.list.queryKey({ pageId: page.id }) }) };
  const edit = useMutation(api.comments.edit.mutationOptions({ ...refresh, meta: { quiet: true } }));
  const remove = useMutation(api.comments.delete.mutationOptions(refresh));
  const author = byId.get(comment.authorId ?? "");
  const mine = comment.authorId === me.id;
  return (
    <div className="comment">
      <Avatar person={author} size={26} />
      <div>
        <header>
          <strong>{author?.name ?? "Former member"}</strong>
          <time>{timeAgo(comment.createdAt)}{comment.editedAt && ", edited"}</time>
          <span className="tools">
            {children}
            {(mine || page.level === "full") && (
              <Menu align="end" trigger={<button type="button" className="icon-button small" aria-label="Comment options"><MoreHorizontal size={15} /></button>}>
                {mine && <MenuItem onSelect={() => setEditing(true)}>Edit</MenuItem>}
                <MenuItem danger onSelect={() => remove.mutate({ id: comment.id })}>{comment.threadId ? "Delete" : "Delete discussion"}</MenuItem>
              </Menu>
            )}
          </span>
        </header>
        {editing ? (
          <Composer placeholder="Edit comment" action="Save" autoFocus initial={comment.body} onCancel={() => setEditing(false)} onSubmit={async (body) => { await edit.mutateAsync({ id: comment.id, body }); setEditing(false); }} />
        ) : (
          <CommentText body={comment.body} />
        )}
      </div>
    </div>
  );
}

export function CommentPanel({ page, threads, canComment, draft, onDraftDone, active, onActivate, onClose }: {
  page: PageData;
  threads: Thread[];
  canComment: boolean;
  draft: CommentDraft | null;
  onDraftDone: (createdId: string | null) => void;
  active: string | null;
  onActivate: (id: string | null) => void;
  onClose: () => void;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const refresh = { onSuccess: () => queryClient.invalidateQueries({ queryKey: api.comments.list.queryKey({ pageId: page.id }) }) };
  const create = useMutation(api.comments.create.mutationOptions({ ...refresh, meta: { quiet: true } }));
  const resolve = useMutation(api.comments.resolve.mutationOptions(refresh));
  const list = useRef<HTMLDivElement>(null);
  const resolved = threads.filter((thread) => thread.resolvedAt);
  const activeResolved = resolved.some((thread) => thread.id === active);
  const shown = showResolved || activeResolved ? resolved : threads.filter((thread) => !thread.resolvedAt);
  useEffect(() => {
    if (active) list.current?.querySelector(`[data-id="${active}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active, threads.length]);
  return (
    <aside className="comments" aria-label="Comments">
      <header>
        <strong>{showResolved || activeResolved ? "Resolved" : "Comments"}</strong>
        {resolved.length > 0 && (
          <button type="button" className="button quiet" onClick={() => { setShowResolved(!(showResolved || activeResolved)); onActivate(null); }}>
            {showResolved || activeResolved ? "Show open" : `Show ${resolved.length} resolved`}
          </button>
        )}
        <IconButton label="Close comments" onClick={onClose}><X size={16} /></IconButton>
      </header>
      <div className="list" ref={list}>
        {draft && (
          <section className="thread active">
            <blockquote>{draft.quote}</blockquote>
            <Composer key={draft.quote} placeholder="Comment on this text" action="Comment" autoFocus onCancel={() => onDraftDone(null)} onSubmit={async (body) => {
              const { id } = await create.mutateAsync({ pageId: page.id, body, anchor: draft.anchor, quote: draft.quote });
              onDraftDone(id);
            }} />
          </section>
        )}
        {shown.map((thread) => (
          <section key={thread.id} data-id={thread.id} className={`thread ${thread.id === active ? "active" : ""}`} onClick={() => onActivate(thread.id)}>
            {thread.quote && <blockquote>{thread.quote}</blockquote>}
            <CommentEntry comment={thread} page={page}>
              {canComment && (
                <IconButton label={thread.resolvedAt ? "Open again" : "Resolve"} className="small" onClick={(event) => { event.stopPropagation(); resolve.mutate({ id: thread.id, resolved: !thread.resolvedAt }); }}>
                  {thread.resolvedAt ? <RotateCcw size={14} /> : <Check size={15} />}
                </IconButton>
              )}
            </CommentEntry>
            {thread.replies.map((reply) => <CommentEntry key={reply.id} comment={reply} page={page} />)}
            {canComment && (thread.id === active || thread.replies.length > 0) && !thread.resolvedAt && (
              <Composer placeholder="Reply" action="Reply" onSubmit={(body) => create.mutateAsync({ pageId: page.id, threadId: thread.id, body })} />
            )}
          </section>
        ))}
        {!shown.length && !draft && (
          <div className="empty">
            <strong>No comments yet</strong>
            {canComment ? (page.kind === "page" ? "Select some text to comment on it, or write about the whole page below." : "Write one below.") : "You can read this page, but not comment on it."}
          </div>
        )}
      </div>
      {canComment && !draft && !showResolved && !activeResolved && (
        <footer>
          <Composer placeholder="Comment on this page" action="Comment" onSubmit={async (body) => onActivate((await create.mutateAsync({ pageId: page.id, body })).id)} />
        </footer>
      )}
    </aside>
  );
}
