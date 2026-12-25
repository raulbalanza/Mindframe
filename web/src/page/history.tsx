import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { useState } from "react";
import type { JsonNode } from "../../../shared/editor/json.ts";
import { DocScopeContext } from "../editor/context.tsx";
import { StaticDocument } from "../editor/editor.tsx";
import { api, type PageData } from "../lib/api.ts";
import { useMembers } from "../lib/session.tsx";
import { Dialog } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

export function HistoryDialog({ page, canRestore, onClose }: { page: PageData; canRestore: boolean; onClose: () => void }) {
  const { byId } = useMembers();
  const { data: versions } = useQuery(api.pages.revisions.queryOptions({ id: page.id }));
  const [chosen, setChosen] = useState<string | null>(null);
  const current = chosen ?? versions?.[0]?.id;
  const { data: version } = useQuery({ ...api.pages.revision.queryOptions({ id: page.id, revisionId: current! }), enabled: !!current });
  const restore = useMutation(
    api.pages.restoreRevision.mutationOptions({
      onSuccess: () => {
        toast("Version restored. The text from before is in the history too.");
        onClose();
      },
    }),
  );
  return (
    <Dialog open onClose={onClose} title="Version history" className="history" hideTitle>
      <div className="version">
        {version ? (
          <DocScopeContext value={{ pageId: page.id, editable: false }}>
            <h1 className="title">{version.title || "Untitled"}</h1>
            <StaticDocument body={version.body as JsonNode} />
          </DocScopeContext>
        ) : versions?.length === 0 ? (
          <div className="empty">
            <strong>No versions yet</strong>
            Mindframe saves a version every ten minutes while somebody is writing.
          </div>
        ) : (
          <div className="center"><div className="spinner" /></div>
        )}
      </div>
      <aside>
        <strong>Version history</strong>
        <div className="versions">
          {versions?.map((entry) => (
            <button key={entry.id} type="button" className="menu-item" data-selected={entry.id === current} onClick={() => setChosen(entry.id)}>
              <span className="grow">
                {format(new Date(entry.createdAt), "MMM d, HH:mm")}
                <small>{byId.get(entry.authorId ?? "")?.name ?? "Mindframe"}{entry.mcp && ", over MCP"}</small>
              </span>
            </button>
          ))}
        </div>
        {canRestore && (
          <button type="button" className="button primary" disabled={!version || restore.isPending} onClick={() => restore.mutate({ id: page.id, revisionId: current! })}>
            Restore this version
          </button>
        )}
      </aside>
    </Dialog>
  );
}
