import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Building2, Lock } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { atLeast } from "../../../shared/access.ts";
import { api, queryClient } from "../lib/api.ts";
import { timeAgo, titleOf } from "../lib/format.ts";
import { usePrivateSpace, useSections } from "../lib/session.tsx";
import { Dialog, PageIcon } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";

interface Choice {
  id: string;
  view: ReactNode;
  run: () => void;
}

/** A field with a list below it, driven by the keyboard. */
function Picker({ title, placeholder, query, onQuery, choices, empty, onClose }: { title: string; placeholder: string; query: string; onQuery: (query: string) => void; choices: Choice[]; empty: string | null; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => setIndex(0), [query, choices.length]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return (
    <Dialog open onClose={onClose} title={title} hideTitle className="search">
      <input
        autoFocus
        placeholder={placeholder}
        aria-label={placeholder}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") setIndex(Math.min(index + 1, choices.length - 1));
          else if (event.key === "ArrowUp") setIndex(Math.max(index - 1, 0));
          else if (event.key === "Enter" && !event.nativeEvent.isComposing) choices[index]?.run();
          else return;
          event.preventDefault();
        }}
      />
      <div className="results" role="listbox" ref={list}>
        {choices.map((choice, position) => (
          <button key={choice.id} type="button" role="option" aria-selected={position === index} className="result" onMouseMove={() => setIndex(position)} onClick={choice.run}>
            {choice.view}
          </button>
        ))}
        {!choices.length && empty && <div className="empty">{empty}</div>}
      </div>
    </Dialog>
  );
}

function Snippet({ text }: { text: string }) {
  // The server wraps matches in control characters, so nothing here is HTML.
  return <span className="snippet">{text.split("\u0001").map((part, index) => {
    if (index === 0) return part;
    const [match, rest] = part.split("\u0002");
    return <span key={index}><mark>{match}</mark>{rest}</span>;
  })}</span>;
}

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const wanted = useDeferredValue(query.trim());
  const recent = useQuery(api.pages.recent.queryOptions());
  const results = useQuery({ ...api.pages.search.queryOptions({ query: wanted, archived: true }), enabled: wanted.length > 0, placeholderData: keepPreviousData });
  const open = (id: string) => {
    navigate(`/p/${id}`);
    onClose();
  };
  const choices: Choice[] = wanted
    ? (results.data ?? []).map((page) => ({
        id: page.id,
        run: () => open(page.id),
        view: (
          <>
            <PageIcon page={page} size={17} />
            <span>{titleOf(page)}</span>
            <span className="where">{page.archived ? "Archived" : page.parentTitle}</span>
            {page.snippet && <Snippet text={page.snippet} />}
          </>
        ),
      }))
    : (recent.data ?? []).map((page) => ({
        id: page.id,
        run: () => open(page.id),
        view: (
          <>
            <PageIcon page={page} size={17} />
            <span>{titleOf(page)}</span>
            <span className="where">{timeAgo(page.visitedAt)}</span>
          </>
        ),
      }));
  const empty = wanted ? (results.isFetching ? null : `No page matches “${wanted}”.`) : "Pages you open will be listed here.";
  return <Picker title="Search" placeholder="Search pages" query={query} onQuery={setQuery} choices={choices} empty={empty} onClose={onClose} />;
}

/** Choose a new place for a page. */
export function MovePage({ page, onClose }: { page: { id: string; title: string; parentId: string | null; level: string }; onClose: () => void }) {
  const sections = useSections();
  const privateSpace = usePrivateSpace();
  const [query, setQuery] = useState("");
  const { data: tree } = useQuery(api.pages.tree.queryOptions());
  const move = useMutation(
    api.pages.move.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: api.pages.tree.queryKey() });
        toast("Page moved");
        onClose();
      },
    }),
  );
  const places = useMemo(() => {
    const byId = new Map((tree ?? []).map((entry) => [entry.id, entry]));
    const isBelow = (id: string | null): boolean => id !== null && (id === page.id || isBelow(byId.get(id)?.parentId ?? null));
    return (tree ?? []).filter((entry) => atLeast(entry.level, "edit") && !isBelow(entry.id) && entry.id !== page.parentId);
  }, [tree, page.id, page.parentId]);
  const wanted = query.toLowerCase().trim();
  // Changing the section shows the page to nobody new, so that takes no more than editing it.
  const here = tree?.find((entry) => entry.id === page.id)?.sectionId;
  const top: Choice[] = (page.level === "full" || here) && !wanted
    ? [
        ...sections.filter(({ id }) => id !== here).map(({ id, name }) => ({ id, run: () => move.mutate({ id: page.id, parentId: null, section: id }), view: <><Building2 size={17} /><span>{name}</span><span className="where">Open to everyone</span></> })),
        ...(privateSpace && page.level === "full" ? [{ id: "private", run: () => move.mutate({ id: page.id, parentId: null, section: "private" as const }), view: <><Lock size={17} /><span>Private</span><span className="where">Only you</span></> }] : []),
      ]
    : [];
  const choices = [
    ...top,
    ...places.filter((entry) => titleOf(entry).toLowerCase().includes(wanted)).slice(0, 40).map((entry): Choice => ({
      id: entry.id,
      run: () => move.mutate({ id: page.id, parentId: entry.id }),
      view: <><PageIcon page={entry} size={17} /><span>{titleOf(entry)}</span></>,
    })),
  ];
  return <Picker title={`Move ${titleOf(page)}`} placeholder={`Move “${titleOf(page)}” to…`} query={query} onQuery={setQuery} choices={choices} empty="No page by that name." onClose={onClose} />;
}
