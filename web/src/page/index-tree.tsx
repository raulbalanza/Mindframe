import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Link } from "react-router";
import type { PageBelow } from "../../../server/pages.ts";
import { usePageHref } from "../editor/context.tsx";
import { useCreatePage } from "../lib/actions.ts";
import { api } from "../lib/api.ts";
import { titleOf } from "../lib/format.ts";
import { foldedInIndex } from "../lib/store.ts";
import { PageIcon } from "../ui/kit.tsx";

/** The body of an index page. `pages` are in order, as the server sends them. */
export function IndexTree({ id, pages }: { id: string; pages: PageBelow[] }) {
  if (!pages.length) return <p className="hint">There are no pages inside this one yet.</p>;
  return <nav aria-label="Pages inside"><Level parentId={id} inside={Map.groupBy(pages, (page) => page.parentId)} /></nav>;
}

function Level({ parentId, inside }: { parentId: string; inside: Map<string, PageBelow[]> }) {
  const href = usePageHref();
  const folded = foldedInIndex.use();
  return (
    <ul className="index-tree">
      {inside.get(parentId)?.map((page) => {
        const open = !folded[page.id];
        return (
          <li key={page.id}>
            <div className="index-row">
              {inside.has(page.id) ? (
                <button type="button" className="twist" aria-label={`${open ? "Collapse" : "Expand"} ${titleOf(page)}`} aria-expanded={open} onClick={() => foldedInIndex.set((all) => ({ ...all, [page.id]: open }))}><ChevronRight size={14} /></button>
              ) : <span className="twist" />}
              <Link to={href(page.id)}><PageIcon page={page} size={18} /><span>{titleOf(page)}</span></Link>
            </div>
            {open && inside.has(page.id) && <Level parentId={page.id} inside={inside} />}
          </li>
        );
      })}
    </ul>
  );
}

export function LiveIndex({ id, editable }: { id: string; editable: boolean }) {
  const { data } = useQuery(api.pages.below.queryOptions({ id }));
  const create = useCreatePage();
  if (!data) return <div className="document-loading" aria-label="Loading"><i /><i /><i /></div>;
  return (
    <>
      <IndexTree id={id} pages={data} />
      {editable && <button type="button" className="button quiet index-add" disabled={create.isPending} onClick={() => create.mutate({ parentId: id })}><Plus size={16} />New page</button>}
    </>
  );
}
