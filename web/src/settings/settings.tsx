import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { NavLink, Navigate, useParams, useSearchParams } from "react-router";
import { ROLES, type Role } from "../../../shared/access.ts";
import { SCHEME_LABELS, SCHEMES } from "../../../shared/colors.ts";
import { api, errorText, queryClient, uploadFile, type Outputs } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { useMe, useMembers } from "../lib/session.tsx";
import { applyTheme, theme, type Theme } from "../lib/store.ts";
import { Avatar, CommitInput, copyText, Dialog, EmojiPicker, Popover, Switch, WorkspaceIcon } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import { Screen } from "../shell/home.tsx";
import { Export } from "./export.tsx";
import { Import } from "./import.tsx";
import { AppKeys, Mcp } from "./mcp.tsx";
import { Sections } from "./sections.tsx";

type Status = Outputs["auth"]["status"];
const ROLE_LABELS: Record<Role, string> = { admin: "Administrator", member: "Member", guest: "Guest" };
const ICON_TYPES = "image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml";
/** Set by the build. Null when it did not know. */
declare const __COMMIT__: string | null;
const refreshStatus = () => queryClient.invalidateQueries({ queryKey: api.auth.status.queryKey() });

/** The commit this was built from, to tell which version is running. */
const Version = () => <footer className="version">Mindframe, {__COMMIT__ ? <>version <span title={__COMMIT__}>{/^[0-9a-f]{40}/.test(__COMMIT__) ? __COMMIT__.slice(0, 7) : __COMMIT__}</span></> : "unknown version"}</footer>;

/** Two screens: the account of the person, and the workspace for administrators. */
export function SettingsScreen({ status }: { status: Status }) {
  const { tab } = useParams();
  const admin = useMe().role === "admin";
  if (tab === "account") {
    return (
      <Screen title="Your account">
        <div className="plain">
          <h1>Your account</h1>
          <Account status={status} />
          <Version />
        </div>
      </Screen>
    );
  }
  if (!admin || !["workspace", "members", "import", "export", "mcp"].includes(tab ?? "")) return <Navigate to="/settings/account" replace />;
  return (
    <Screen title="Workspace settings">
      <div className="plain">
        <h1>Workspace settings</h1>
        <nav className="tabs">
          <NavLink to="/settings/workspace">General</NavLink>
          <NavLink to="/settings/members">Members</NavLink>
          <NavLink to="/settings/import">Import</NavLink>
          <NavLink to="/settings/export">Export</NavLink>
          <NavLink to="/settings/mcp">MCP</NavLink>
        </nav>
        {tab === "workspace" && <Workspace status={status} />}
        {tab === "members" && <Members status={status} />}
        {tab === "mcp" && <Mcp />}
        {tab === "import" && <Import />}
        {tab === "export" && <Export />}
        <Version />
      </div>
    </Screen>
  );
}

function Account({ status }: { status: Status }) {
  const me = useMe();
  const [params] = useSearchParams();
  const { data: account } = useQuery({ ...api.auth.account.queryOptions(), staleTime: 0 });
  const refreshAccount = () => queryClient.invalidateQueries({ queryKey: api.auth.account.queryKey() });
  const update = useMutation(api.auth.updateProfile.mutationOptions({ onSuccess: refreshStatus }));
  const avatar = useMutation({
    mutationFn: async (file: File) => update.mutateAsync({ avatarFileId: (await uploadFile(file)).id }),
    onError: (error) => toast(error.message, { bad: true }),
    meta: { quiet: true },
  });
  const password = useMutation(api.auth.changePassword.mutationOptions({ meta: { quiet: true }, onSuccess: () => { toast("Password saved. Other devices were signed out."); return refreshAccount(); } }));
  const disconnect = useMutation(api.auth.disconnectOidc.mutationOptions({ onSuccess: refreshAccount }));
  const revoke = useMutation(api.auth.revokeSession.mutationOptions({ onSuccess: refreshAccount }));
  const current = theme.use();
  const error = params.get("error");
  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}
      <section>
        <h2>Profile</h2>
        <div className="setting">
          <Avatar person={me} size={56} />
          <div style={{ display: "flex", gap: 8 }}>
            <label className="button">{avatar.isPending ? "Uploading…" : "Upload photo"}<input type="file" className="sr-only" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={(event) => event.target.files?.[0] && avatar.mutate(event.target.files[0])} /></label>
            {me.avatarFileId && <button type="button" className="button quiet" onClick={() => update.mutate({ avatarFileId: null })}>Remove</button>}
          </div>
        </div>
        <label className="field" style={{ width: "min(380px, 100%)" }}>
          <span>Name</span>
          <CommitInput value={me.name} maxLength={100} onCommit={(name) => name.trim() && update.mutate({ name })} />
        </label>
        <div className="field"><span>Email</span>{me.email}</div>
      </section>
      <section>
        <h2>Appearance</h2>
        <select className="input" style={{ width: 200 }} aria-label="Appearance" value={current} onChange={(event) => { theme.set(event.target.value as Theme); applyTheme(); }}>
          <option value="system">Match system</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </section>
      {status.passwordLogin && account && (
        <section>
          <h2>{account.hasPassword ? "Change password" : "Set a password"}</h2>
          {!account.hasPassword && <p className="hint">With a password you can also sign in without {status.oidc?.name ?? "single sign-on"}.</p>}
          {password.error && <div className="error" role="alert">{errorText(password.error)}</div>}
          <form onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            password.mutate({ current: (values.get("current") as string) ?? undefined, next: values.get("next") as string }, { onSuccess: () => form.reset() });
          }}>
            {account.hasPassword && <label className="field"><span>Current password</span><input className="input" name="current" type="password" autoComplete="current-password" required /></label>}
            <label className="field"><span>New password</span><input className="input" name="next" type="password" autoComplete="new-password" minLength={10} required /><small>At least 10 characters.</small></label>
            <button className="button" style={{ justifySelf: "start" }} disabled={password.isPending}>Save password</button>
          </form>
        </section>
      )}
      {status.oidc && account && (
        <section>
          <h2>{status.oidc.name[0]!.toUpperCase() + status.oidc.name.slice(1)}</h2>
          <div className="setting">
            <div>{account.connected ? `You can sign in with ${status.oidc.name}.` : `Connect your ${status.oidc.name} account to sign in with it.`}</div>
            {account.connected ? <button type="button" className="button" onClick={() => disconnect.mutate()}>Disconnect</button> : <a className="button" href="/auth/oidc?connect=1">Connect</a>}
          </div>
        </section>
      )}
      {account && <AppKeys />}
      <section>
        <h2>Signed-in devices</h2>
        <ul className="rows">
          {account?.sessions.map((session) => (
            <li key={session.id}>
              <div className="main"><span>{device(session.userAgent)}{session.current && " (this one)"}</span><small>{session.ip}, last used {timeAgo(session.lastUsedAt)}</small></div>
              {!session.current && <button type="button" className="button" onClick={() => revoke.mutate({ id: session.id })}>Sign out</button>}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function device(agent: string | null): string {
  const browser = /Edg\//.test(agent ?? "") ? "Edge" : /Firefox\//.test(agent ?? "") ? "Firefox" : /Chrome\//.test(agent ?? "") ? "Chrome" : /Safari\//.test(agent ?? "") ? "Safari" : "Unknown browser";
  const system = /iPhone|iPad/.test(agent ?? "") ? "iOS" : /Android/.test(agent ?? "") ? "Android" : /Mac OS/.test(agent ?? "") ? "macOS" : /Windows/.test(agent ?? "") ? "Windows" : /Linux/.test(agent ?? "") ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

function LinkDialog({ title, text, link, onClose }: { title: string; text: string; link: string | null; onClose: () => void }) {
  return (
    <Dialog open={!!link} onClose={onClose} title={title} description={text}>
      <div className="copy-link" style={{ marginTop: 12 }}><div>
        <input className="input" readOnly value={link ?? ""} aria-label="Link" onFocus={(event) => event.target.select()} />
        <button type="button" className="button primary" onClick={async () => { if (await copyText(link!)) toast("Link copied"); }}>Copy</button>
      </div></div>
    </Dialog>
  );
}

function Members({ status }: { status: Status }) {
  const me = useMe();
  const { all } = useMembers();
  const { data: invitations } = useQuery(api.members.invitations.queryOptions());
  const [link, setLink] = useState<{ title: string; text: string; url: string } | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: api.members.invitations.queryKey() });
    void queryClient.invalidateQueries({ queryKey: api.members.list.queryKey() });
  };
  const invite = useMutation(api.members.invite.mutationOptions({ meta: { quiet: true }, onSuccess: refresh }));
  const revoke = useMutation(api.members.revokeInvitation.mutationOptions({ onSuccess: refresh }));
  const update = useMutation(api.members.update.mutationOptions({ onSettled: refresh }));
  const reset = useMutation(api.members.resetLink.mutationOptions());
  return (
    <>
      <section>
        <h2>Invite somebody</h2>
        {invite.error && <div className="error" role="alert">{errorText(invite.error)}</div>}
        <form style={{ display: "flex", flexWrap: "wrap", width: "100%" }} onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          const email = values.get("email") as string;
          invite.mutate({ email, role: values.get("role") as Role }, {
            onSuccess: ({ link: url, emailed }) => {
              form.reset();
              if (emailed) toast(`Invitation sent to ${email}`);
              else setLink({ title: "Invitation ready", text: `Send this link to ${email}. It works once and expires in 14 days.`, url });
            },
          });
        }}>
          <input className="input" style={{ flex: "1 1 220px" }} name="email" type="email" required placeholder="name@example.com" aria-label="Email" />
          <select className="input" style={{ width: 150 }} name="role" aria-label="Role" defaultValue="member">{ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}</select>
          <button className="button primary" style={{ minHeight: 34 }} disabled={invite.isPending}>Invite</button>
        </form>
        <p className="hint">Members see every workspace page. Guests only see pages that are shared with them.</p>
        {!!invitations?.length && (
          <ul className="rows">
            {invitations.map((entry) => (
              <li key={entry.id}>
                <div className="main"><span>{entry.email}</span><small>Invited as {ROLE_LABELS[entry.role].toLowerCase()}</small></div>
                <button type="button" className="button quiet" onClick={() => revoke.mutate({ id: entry.id })}>Withdraw</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2>{all.filter((member) => !member.deactivated).length} people</h2>
        <ul className="rows">
          {all.map((member) => (
            <li key={member.id}>
              <Avatar person={member} size={32} />
              <div className="main">
                <span>{member.name}{member.id === me.id && " (you)"}</span>
                <small>{member.deactivated ? "Deactivated" : member.email}</small>
              </div>
              {!member.deactivated && (
                <select className="input bare" aria-label={`Role of ${member.name}`} value={member.role} onChange={(event) => update.mutate({ id: member.id, role: event.target.value as Role })}>
                  {ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                </select>
              )}
              {status.passwordLogin && !member.deactivated && member.id !== me.id && (
                <button type="button" className="button quiet" onClick={() => reset.mutate({ id: member.id }, { onSuccess: ({ link: url }) => setLink({ title: "Reset link ready", text: `Send this link to ${member.name} to choose a new password. It works once and expires in 24 hours.`, url }) })}>Reset password</button>
              )}
              {member.id !== me.id && <button type="button" className={`button quiet ${member.deactivated ? "" : "danger"}`} onClick={() => update.mutate({ id: member.id, deactivated: !member.deactivated })}>{member.deactivated ? "Reactivate" : "Deactivate"}</button>}
            </li>
          ))}
        </ul>
      </section>
      <LinkDialog title={link?.title ?? ""} text={link?.text ?? ""} link={link?.url ?? null} onClose={() => setLink(null)} />
    </>
  );
}

function Workspace({ status }: { status: Status }) {
  const update = useMutation(api.members.updateWorkspace.mutationOptions({ onSuccess: refreshStatus }));
  const [picking, setPicking] = useState(false);
  const upload = useMutation({
    mutationFn: async (file: File) => update.mutateAsync({ iconFileId: (await uploadFile(file)).id }),
    onError: (error) => toast(errorText(error), { bad: true }),
    meta: { quiet: true },
  });
  const { workspace } = status;
  if (!workspace) return null;
  return (
    <>
      <section>
        <h2>Name and icon</h2>
        <div className="setting" style={{ justifyContent: "start" }}>
          <Popover className="" open={picking} onOpenChange={setPicking} trigger={<button type="button" className="big-icon" style={{ display: "flex", margin: 0, padding: 4 }} aria-label="Change icon" disabled={upload.isPending}><WorkspaceIcon workspace={workspace} size={40} /></button>}>
            <div className="icon-upload">
              <label className="button">Upload image<input type="file" className="sr-only" accept={ICON_TYPES} onChange={(event) => { const file = event.target.files?.[0]; if (file) upload.mutate(file); setPicking(false); }} /></label>
            </div>
            <EmojiPicker onPick={(icon) => { update.mutate({ icon }); setPicking(false); }} onRemove={workspace.icon || workspace.iconFileId ? () => { update.mutate({ icon: null }); setPicking(false); } : undefined} />
          </Popover>
          <div><CommitInput aria-label="Workspace name" style={{ maxWidth: 320 }} value={workspace.name} maxLength={100} onCommit={(name) => name.trim() && update.mutate({ name })} /></div>
        </div>
        <p className="hint" role="status">{upload.isPending ? "Uploading the image…" : "Select the icon to upload an image or choose an emoji. Square images fit best."}</p>
      </section>
      <section>
        <h2>Color scheme</h2>
        <p className="hint">For everybody in this workspace, and on public pages. Each has a light and a dark version, which people choose for themselves.</p>
        <fieldset className="schemes" aria-label="Color scheme">
          {SCHEMES.map((scheme) => (
            <label key={scheme}>
              <input type="radio" name="scheme" value={scheme} checked={workspace.colorScheme === scheme} onChange={() => {
                // Shown at once, not only when the server has answered.
                queryClient.setQueryData(api.auth.status.queryKey(), (current) => current?.workspace ? { ...current, workspace: { ...current.workspace, colorScheme: scheme } } : current);
                update.mutate({ colorScheme: scheme }, { onError: () => void refreshStatus() });
              }} />
              <span className="scheme" data-scheme={scheme} aria-hidden><span /></span>
              <span className="name">{SCHEME_LABELS[scheme]}</span>
            </label>
          ))}
        </fieldset>
      </section>
      <Sections privateSpace={workspace.privateSpace} onPrivateSpace={(privateSpace) => update.mutate({ privateSpace })} />
      <section>
        <h2>Pages</h2>
        <div className="setting">
          <div><span className="label">Subpages in favorites</span><p className="hint">Favorites can be unfolded in the sidebar, to browse the pages inside them.</p></div>
          <Switch label="Subpages in favorites" checked={workspace.favoriteSubpages} onChange={(favoriteSubpages) => update.mutate({ favoriteSubpages })} />
        </div>
        <div className="setting">
          <div><span className="label">Page hierarchy in the archive</span><p className="hint">Archived pages are listed below their parent pages. Parents that are not archived appear as empty, read-only copies. When off, archived pages are listed without their parents.</p></div>
          <Switch label="Page hierarchy in the archive" checked={workspace.archiveHierarchy} onChange={(archiveHierarchy) => update.mutate({ archiveHierarchy })} />
        </div>
      </section>
      <section>
        <h2>Joining</h2>
        {status.passwordLogin && (
          <div className="setting">
            <div><span className="label">Open sign-up</span><p className="hint">Anyone who can reach this address can create an account and see workspace pages. When off, people need an invitation.</p></div>
            <Switch label="Open sign-up" checked={workspace.openSignup} onChange={(openSignup) => update.mutate({ openSignup })} />
          </div>
        )}
        <div className="setting">
          <div><span className="label">Single sign-on</span><p className="hint">{status.oidc ? `People can sign in with ${status.oidc.name}. The connection is set in the server configuration.` : "Not set up. Add OIDC_ISSUER and OIDC_CLIENT_ID to the server configuration to connect Keycloak or another provider."}</p></div>
        </div>
      </section>
    </>
  );
}
