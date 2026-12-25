import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "react-router";
import { byPosition } from "../../../shared/order.ts";
import { useUnarchivePage } from "../lib/actions.ts";
import { api, type Outputs } from "../lib/api.ts";
import { timeAgo, titleOf } from "../lib/format.ts";
import { useMembers } from "../lib/session.tsx";
import { PageIcon } from "../ui/kit.tsx";
import { Screen } from "./home.tsx";

type Entry = Outputs["pages"]["archived"][number];

function useArchive() {
  const { data } = useQuery({ ...api.pages.archived.queryOptions(), staleTime: 0 });
  const { data: status } = useQuery(api.auth.status.queryOptions());
  const hierarchy = status?.workspace?.archiveHierarchy ?? true;
  // Without the pages above them, the ones archived last come first.
  const newest = (a: Entry, b: Entry) => +new Date(b.archivedAt ?? 0) - +new Date(a.archivedAt ?? 0);
  const below = (parentId: string | null) => (data ?? []).filter((page) => page.parentId === parentId).sort(parentId === null && !hierarchy ? newest : byPosition);
  return { data, below };
}

function Entries({ parentId, below }: { parentId: string | null; below: (parentId: string | null) => Entry[] }) {
  const { byId } = useMembers();
  const restore = useUnarchivePage();
  const pages = below(parentId);
  if (!pages.length) return null;
  return (
    <ul className="archive">
      {pages.map((page) => (
        <li key={page.id}>
          <div className={`archive-row ${page.placeholder ? "copy" : ""}`}>
            <Link to={page.placeholder ? `/archive/${page.id}` : `/p/${page.id}`}><PageIcon page={page} size={18} /><span>{titleOf(page)}</span></Link>
            {page.placeholder ? <small>not archived</small> : page.canRestore && (
              <>
                <small title={byId.get(page.archivedBy ?? "")?.name}>{timeAgo(page.archivedAt!)}</small>
                <button type="button" className="button" disabled={restore.isPending} aria-label={`Restore ${titleOf(page)}`} onClick={() => restore.mutate({ id: page.id })}>Restore</button>
              </>
            )}
          </div>
          <Entries parentId={page.id} below={below} />
        </li>
      ))}
    </ul>
  );
}

export function ArchiveScreen() {
  const { data, below } = useArchive();
  return (
    <Screen title="Archive">
      <div className="plain">
        <h1>Archive</h1>
        <p>Pages that are done, but worth keeping. They can be read and searched, not changed, and stay here until you restore them.</p>
        {data?.length === 0 && <div className="empty"><strong>Nothing is archived</strong>Choose “Archive” in the menu of a page, or drag the page here in the sidebar.</div>}
        <Entries parentId={null} below={below} />
      </div>
    </Screen>
  );
}

/** Stands in for a page that is not archived, but has archived pages below it. */
export function PlaceholderScreen() {
  const { id } = useParams();
  const { data, below } = useArchive();
  const page = data?.find((entry) => entry.id === id);
  if (!data) return <div className="center"><div className="spinner" /></div>;
  if (!page) return <Navigate to="/archive" replace />;
  if (!page.placeholder) return <Navigate to={`/p/${page.id}`} replace />;
  return (
    <Screen title={titleOf(page)}>
      <div className="banner calm">
        <span>This empty copy only keeps the place of the archived pages below. The page itself is not archived.</span>
        <Link className="button" to={`/p/${page.id}`}>Open the page</Link>
      </div>
      <div className="plain">
        <h1>{page.icon && `${page.icon} `}{titleOf(page)}</h1>
        <p><Link to="/archive">Back to the archive</Link></p>
        <Entries parentId={page.id} below={below} />
      </div>
    </Screen>
  );
}
