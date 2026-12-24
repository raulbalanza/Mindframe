import { useMutation, useQuery } from "@tanstack/react-query";
import { Building2, Globe, Lock, Share2, UserPlus } from "lucide-react";
import { useState } from "react";
import type { Level } from "../../../shared/access.ts";
import { api, errorText, queryClient, type PageData } from "../lib/api.ts";
import { useMe, usePrivateSpace, useMembers } from "../lib/session.tsx";
import { Avatar, copyText, Popover, Switch } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

const LEVEL_LABELS: Record<Level, string> = { full: "Full access", edit: "Can edit", comment: "Can comment", view: "Can view" };

function LevelSelect({ value, onChange, disabled, onRemove, label }: { value: Level; onChange: (level: Level) => void; disabled?: boolean; onRemove?: () => void; label: string }) {
  return (
    <select className="input bare" aria-label={label} disabled={disabled} value={value} onChange={(event) => (event.target.value === "remove" ? onRemove?.() : onChange(event.target.value as Level))}>
      {(Object.keys(LEVEL_LABELS) as Level[]).map((level) => <option key={level} value={level}>{LEVEL_LABELS[level]}</option>)}
      {onRemove && <option value="remove">Remove access</option>}
    </select>
  );
}

export function ShareButton({ page }: { page: PageData }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="padded share" trigger={
      <button type="button" className="button quiet">
        {page.isPublic ? <Globe size={16} /> : <Share2 size={16} />}
        <span className="label-text">Share</span>
      </button>
    }>
      <SharePanel page={page} />
    </Popover>
  );
}

function SharePanel({ page }: { page: PageData }) {
  const me = useMe();
  const { active, byId } = useMembers();
  const { data } = useQuery(api.sharing.get.queryOptions({ id: page.id }));
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level>("edit");
  const privateSpace = usePrivateSpace();
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const refresh = {
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: api.sharing.get.queryKey({ id: page.id }) });
      void queryClient.invalidateQueries({ queryKey: api.pages.get.queryKey({ id: page.id }) });
    },
  };
  const grant = useMutation(api.sharing.grant.mutationOptions(refresh));
  const revoke = useMutation(api.sharing.revoke.mutationOptions(refresh));
  const setAccess = useMutation(api.sharing.setAccess.mutationOptions(refresh));
  const setPublic = useMutation(api.sharing.setPublic.mutationOptions(refresh));
  const invite = useMutation(api.members.inviteGuest.mutationOptions({ meta: { quiet: true } }));
  if (!data) return <div className="spinner" />;

  const full = data.level === "full";
  const present = new Set(data.people.map((person) => person.userId));
  const wanted = query.trim().toLowerCase();
  const matches = wanted ? active.filter((member) => !present.has(member.id) && `${member.name} ${member.email ?? ""}`.toLowerCase().includes(wanted)).slice(0, 5) : [];
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(wanted) && !active.some((member) => member.email === wanted);
  const mode = data.access === "inherit" ? "inherit" : data.access;

  return (
    <div className="share-panel">
      {full && (
        <div className="share-add">
          <input className="input" placeholder={me.role === "guest" ? "Add people by name" : "Add people by name or email"} aria-label="Add people" value={query} onChange={(event) => { setQuery(event.target.value); setInviteLink(null); }} />
          <LevelSelect label="Access for new people" value={level} onChange={setLevel} />
        </div>
      )}
      {matches.map((member) => (
        <button key={member.id} type="button" className="menu-item" onClick={() => { grant.mutate({ id: page.id, userIds: [member.id], level }); setQuery(""); }}>
          <Avatar person={member} size={24} />
          <span className="grow">{member.name}</span>
          <span className="end">{member.role === "guest" ? "Guest" : member.email}</span>
        </button>
      ))}
      {isEmail && me.role !== "guest" && !inviteLink && (
        <button type="button" className="menu-item" disabled={invite.isPending} onClick={() => invite.mutate({ email: wanted, pageId: page.id, level }, {
          onSuccess: ({ link, emailed }) => {
            if (emailed) {
              toast(`Invitation sent to ${wanted}`);
              setQuery("");
            } else setInviteLink(link);
          },
          onError: (error) => toast(errorText(error), { bad: true }),
        })}>
          <UserPlus size={18} />
          <span className="grow">Invite {wanted} as a guest</span>
        </button>
      )}
      {inviteLink && (
        <div className="copy-link">
          <p className="hint">Send this link to {wanted}. It works once and expires in 14 days.</p>
          <div><input className="input" readOnly value={inviteLink} aria-label="Invitation link" onFocus={(event) => event.target.select()} />
          <button type="button" className="button" onClick={async () => { if (await copyText(inviteLink)) toast("Link copied"); }}>Copy</button></div>
        </div>
      )}

      <div className="share-row">
        {data.effectiveAccess === "workspace" ? <Building2 size={18} /> : <Lock size={18} />}
        <select className="input bare grow" aria-label="Who can open this page" disabled={!full} value={mode} onChange={(event) => setAccess.mutate({ id: page.id, access: event.target.value as "inherit" })}>
          {data.hasParent && <option value="inherit">Same as the page above</option>}
          <option value="workspace" disabled={me.role === "guest"}>Everyone in the workspace</option>
          {(privateSpace || data.hasParent || mode === "private") && <option value="private">Only people below</option>}
        </select>
        {data.effectiveAccess === "workspace" && (
          <LevelSelect label="Access for everyone" value={data.workspaceLevel} disabled={!full || data.inherited} onChange={(next) => setAccess.mutate({ id: page.id, access: "workspace", workspaceLevel: next })} />
        )}
      </div>
      <div className="share-people">
        {data.people.map((person) => {
          const member = byId.get(person.userId);
          return (
            <div className="share-row" key={person.userId}>
              <Avatar person={member} size={24} />
              <span className="grow">{member?.name ?? "Former member"}{person.userId === me.id && " (you)"}</span>
              {person.isOwner ? <span className="hint">Owner</span> : (
                <LevelSelect label={`Access for ${member?.name}`} value={person.level} disabled={!full} onChange={(next) => grant.mutate({ id: page.id, userIds: [person.userId], level: next })} onRemove={person.direct ? () => revoke.mutate({ id: page.id, userId: person.userId }) : undefined} />
              )}
            </div>
          );
        })}
      </div>

      <div className="menu-line" />
      <div className="share-row">
        <Globe size={18} />
        <span className="grow">Public link<small>{data.share ? "Anyone with the link can view this page." : "Let anyone view this page without an account."}</small></span>
        <Switch label="Public link" disabled={!full} checked={!!data.share} onChange={(enabled) => setPublic.mutate({ id: page.id, enabled })} />
      </div>
      {data.share && (
        <>
          <div className="share-row">
            <span className="grow" style={{ paddingLeft: 28 }}>Include the pages below it</span>
            <Switch label="Include the pages below it" disabled={!full} checked={data.share.includeSubpages} onChange={(includeSubpages) => setPublic.mutate({ id: page.id, enabled: true, includeSubpages })} />
          </div>
          <div className="copy-link"><div>
            <input className="input" readOnly value={data.share.url} aria-label="Public link" onFocus={(event) => event.target.select()} />
            <button type="button" className="button" onClick={async () => { if (await copyText(data.share!.url)) toast("Link copied"); }}>Copy</button>
          </div></div>
        </>
      )}
    </div>
  );
}
