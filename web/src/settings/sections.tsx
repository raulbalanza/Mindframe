import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Lock, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorText, queryClient } from "../lib/api.ts";
import { useSections } from "../lib/session.tsx";
import { CommitInput, Dialog, IconButton, Switch } from "../ui/kit.tsx";

const refresh = () => Promise.all([api.sections.list, api.pages.tree].map((query) => queryClient.invalidateQueries({ queryKey: query.queryKey() })));

export function Sections({ privateSpace, onPrivateSpace }: { privateSpace: boolean; onPrivateSpace: (on: boolean) => void }) {
  const sections = useSections();
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const create = useMutation(api.sections.create.mutationOptions({ onSuccess: () => { setName(""); return refresh(); }, meta: { quiet: true } }));
  // After a name that was refused, the field goes back to the one that counts.
  const [refused, setRefused] = useState(0);
  const rename = useMutation(api.sections.rename.mutationOptions({ onSettled: refresh, onError: () => setRefused((count) => count + 1) }));
  const move = useMutation(api.sections.move.mutationOptions({ onSettled: refresh }));
  const doomed = sections.find((section) => section.id === deleting);
  return (
    <section>
      <h2>Sections</h2>
      <p>Sections divide the sidebar. Every member sees all of them, and can add pages there.</p>
      <ul className="sections">
        {sections.map((section, index) => (
          <li key={section.id}>
            <CommitInput
              key={refused}
              aria-label={`Name of the section ${section.name}`}
              value={section.name}
              maxLength={100}
              onCommit={(next) => next.trim() && rename.mutate({ id: section.id, name: next })}
            />
            <IconButton label={`Move ${section.name} up`} disabled={index === 0 || move.isPending} onClick={() => move.mutate({ id: section.id, afterId: sections[index - 2]?.id ?? null })}><ArrowUp size={16} /></IconButton>
            <IconButton label={`Move ${section.name} down`} disabled={index === sections.length - 1 || move.isPending} onClick={() => move.mutate({ id: section.id, afterId: sections[index + 1]!.id })}><ArrowDown size={16} /></IconButton>
            <IconButton label={sections.length > 1 ? `Delete ${section.name}` : "The last section cannot be deleted"} disabled={sections.length < 2} onClick={() => setDeleting(section.id)}><Trash2 size={16} /></IconButton>
          </li>
        ))}
      </ul>
      <form
        className="new-section"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) create.mutate({ name });
        }}
      >
        <input className="input" aria-label="Name of the new section" placeholder="Name of a new section" maxLength={100} value={name} onChange={(event) => { setName(event.target.value); create.reset(); }} />
        <button className="button" disabled={!name.trim() || create.isPending}><Plus size={16} />Add section</button>
      </form>
      {create.isError && <p className="error" role="alert">{errorText(create.error)}</p>}
      <div className="setting">
        <div><span className="label"><Lock size={14} /> Private</span><p className="hint">A special section that everyone has for themselves, for pages that only they can see until they share them. When off, new pages go to the first section above. Private pages that already exist stay private.</p></div>
        <Switch label="Private pages" checked={privateSpace} onChange={onPrivateSpace} />
      </div>
      {doomed && <DeleteSection key={doomed.id} section={doomed} others={sections.filter((section) => section !== doomed)} onClose={() => setDeleting(null)} />}
    </section>
  );
}

function DeleteSection({ section, others, onClose }: { section: { id: string; name: string }; others: { id: string; name: string }[]; onClose: () => void }) {
  const [picked, setPicked] = useState("");
  const moveTo = (others.find((other) => other.id === picked) ?? others[0])?.id;
  const remove = useMutation(api.sections.remove.mutationOptions({ onSuccess: async () => { await refresh(); onClose(); } }));
  return (
    <Dialog open onClose={onClose} title={`Delete “${section.name}”?`} description="No page is lost. The pages in this section move to another one, also those in the archive and the trash.">
      <label className="field">
        <span>Move its pages to</span>
        <select className="input" value={moveTo} onChange={(event) => setPicked(event.target.value)}>
          {others.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
        </select>
      </label>
      <div className="actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="button" className="button danger" disabled={!moveTo || remove.isPending} onClick={() => remove.mutate({ id: section.id, moveTo: moveTo! })}>Delete section</button>
      </div>
    </Dialog>
  );
}
