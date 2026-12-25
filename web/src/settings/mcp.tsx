import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import type { McpAccess } from "../../../shared/access.ts";
import { api, errorText, queryClient, type Outputs } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { Confirm, copyText, Dialog, Switch } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

const LABELS: Record<McpAccess, string> = { none: "No access", read: "Read", write: "Read and write" };
const refresh = () => Promise.all([api.mcp.settings.queryKey(), api.mcp.keys.queryKey()].map((queryKey) => queryClient.invalidateQueries({ queryKey })));

/** For administrators: whether apps such as AI assistants can connect, and which sections they can use. */
export function Mcp() {
  const { data } = useQuery({ ...api.mcp.settings.queryOptions(), staleTime: 0 });
  const setEnabled = useMutation(api.mcp.setEnabled.mutationOptions({ onSettled: refresh }));
  const setAccess = useMutation(api.mcp.setAccess.mutationOptions({ onSettled: refresh }));
  if (!data) return null;
  return (
    <>
      <section>
        <h2>Connect apps over MCP</h2>
        <div className="setting">
          <div><span className="label">MCP server</span><p className="hint">AI assistants and other apps that speak the Model Context Protocol can work with pages. Each app acts for the person whose key it uses. When off, no app can connect.</p></div>
          <Switch label="MCP server" checked={data.on} disabled={setEnabled.isPending} onChange={(on) => setEnabled.mutate({ on })} />
        </div>
        <CopyField label="Address" value={data.url} />
        {data.on && <p className="hint">Everybody creates their own keys in <Link to="/settings/account#apps">their account</Link>.</p>}
      </section>
      <section>
        <h2>Access to sections</h2>
        <p>This is the most that any app can do. It never gets further than the person it acts for. For their private pages, people decide themselves. The archive and the trash are always out of reach.</p>
        <ul className="sections access">
          {data.sections.map((section) => (
            <li key={section.id}>
              <span>{section.name}</span>
              <AccessSelect label={`Access to ${section.name}`} value={section.access} disabled={setAccess.isPending} onChange={(access) => setAccess.mutate({ id: section.id, access })} />
            </li>
          ))}
        </ul>
        {data.on && data.sections.every((section) => section.access === "none") && <p className="hint">Apps can connect, but they do not see any section yet. Give them access to one.</p>}
      </section>
    </>
  );
}

type Key = Outputs["mcp"]["keys"]["keys"][number];

/** For everybody: the keys of their own apps. */
export function AppKeys() {
  const { data } = useQuery({ ...api.mcp.keys.queryOptions(), staleTime: 0 });
  const [created, setCreated] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Key | null>(null);
  const create = useMutation(api.mcp.createKey.mutationOptions({ meta: { quiet: true }, onSuccess: ({ key }) => { setCreated(key); return refresh(); } }));
  const update = useMutation(api.mcp.updateKey.mutationOptions({ onSettled: refresh }));
  const remove = useMutation(api.mcp.removeKey.mutationOptions({ onSettled: refresh }));
  const section = useRef<HTMLElement>(null);
  const linked = useLocation().hash === "#apps";
  const loaded = !!data;
  useEffect(() => { if (linked && loaded) section.current?.scrollIntoView(); }, [linked, loaded]);
  if (!data || (!data.on && !data.keys.length)) return null;
  const sections = data.sections.map((section) => `${section.name} (${LABELS[section.access].toLowerCase()})`).join(", ");
  return (
    <section id="apps" ref={section}>
      <h2>Connected apps</h2>
      {data.on ? (
        <>
          <p>With a key, an AI assistant or another app can work in Mindframe for you, over MCP. It never sees more than you do, and its changes appear under your name.</p>
          <p className="hint">{sections ? `Sections that apps can use: ${sections}.` : "An administrator has not opened any section for apps yet."} For your private pages, and those others share with you from theirs, you decide for each key.</p>
          {create.error && <div className="error" role="alert">{errorText(create.error)}</div>}
          <form style={{ display: "flex", flexWrap: "wrap", alignItems: "end", width: "100%" }} onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            create.mutate({ name: values.get("name") as string, privateAccess: values.get("private") as McpAccess }, { onSuccess: () => form.reset() });
          }}>
            <label className="field" style={{ flex: "1 1 200px" }}><span>Name of the app</span><input className="input" name="name" required maxLength={100} placeholder="Assistant on my laptop" /></label>
            <label className="field" style={{ width: 170 }}><span>Private pages</span><AccessSelect name="private" /></label>
            <button className="button primary" style={{ minHeight: 34 }} disabled={create.isPending}>Create key</button>
          </form>
        </>
      ) : <p>An administrator turned off the connection for apps. Your keys do not work until it is on again.</p>}
      {!!data.keys.length && (
        <ul className="rows">
          {data.keys.map((key) => (
            <li key={key.id}>
              <div className="main"><span>{key.name}</span><small>Created {timeAgo(key.createdAt)}, {key.lastUsedAt ? `last used ${timeAgo(key.lastUsedAt)}` : "not used yet"}</small></div>
              <AccessSelect label={`Private pages for ${key.name}`} prefix="Private pages: " value={key.privateAccess} disabled={update.isPending} onChange={(privateAccess) => update.mutate({ id: key.id, privateAccess })} />
              <button type="button" className="button quiet danger" aria-label={`Delete the key of ${key.name}`} onClick={() => setDeleting(key)}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!created} onClose={() => setCreated(null)} title="Copy the key now" description="It is shown only this once. Keep it like a password: whoever has it can act for you.">
        <div style={{ display: "grid", gap: 14, marginTop: 14 }}>
          <CopyField label="Address" value={data.url} />
          <CopyField label="Key" value={created ?? ""} />
          <p className="hint" style={{ margin: 0 }}>Apps send it as the header “Authorization: Bearer”, followed by the key. The documentation of Mindframe has examples, in docs/mcp.md.</p>
        </div>
      </Dialog>
      <Confirm open={!!deleting} title={`Delete the key of ${deleting?.name}?`} text="The app that uses it loses its access at once." action="Delete key" onConfirm={() => remove.mutate({ id: deleting!.id })} onClose={() => setDeleting(null)} />
    </section>
  );
}

function AccessSelect({ label, prefix, name, value, disabled, onChange }: { label?: string; prefix?: string; name?: string; value?: McpAccess; disabled?: boolean; onChange?: (access: McpAccess) => void }) {
  return (
    <select className={`input ${prefix ? "bare" : ""}`} aria-label={label} name={name} value={value} disabled={disabled} onChange={(event) => onChange?.(event.target.value as McpAccess)}>
      {Object.entries(LABELS).map(([access, text]) => <option key={access} value={access}>{prefix ? prefix + text.toLowerCase() : text}</option>)}
    </select>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="field" style={{ width: "100%" }}>
      <span>{label}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <input className="input" readOnly value={value} aria-label={label} onFocus={(event) => event.target.select()} />
        <button type="button" className="button" aria-label={`Copy ${label.toLowerCase()}`} onClick={async () => { if (await copyText(value)) toast(`${label} copied`); else toast("The browser did not allow copying. Select the text and copy it yourself.", { bad: true }); }}>Copy</button>
      </div>
    </div>
  );
}
