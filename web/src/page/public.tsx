import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { TextSearch } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { Link, useParams } from "react-router";
import type { JsonNode } from "../../../shared/editor/json.ts";
import { DocScopeContext, type DocScope, type PublicDatabase } from "../editor/context.tsx";
import { StaticDocument } from "../editor/editor.tsx";
import { api } from "../lib/api.ts";
import { modifier, titleOf } from "../lib/format.ts";
import { IconButton, Logo, PageIcon } from "../ui/kit.tsx";
import { IndexTree } from "./index-tree.tsx";
import { FindInPage } from "./find.tsx";
import { coverStyle } from "./page.tsx";

const InlineDatabase = lazy(() => import("../database/inline.tsx"));

export default function PublicPage() {
  const { shareId, pageId } = useParams() as { shareId: string; pageId?: string };
  const { data: page, error } = useQuery({ ...api.public.page.queryOptions({ shareId, pageId }), placeholderData: keepPreviousData });
  const find = useRef<() => void>(null);
  useEffect(() => {
    if (page) document.title = titleOf(page);
  }, [page]);
  const scope = useMemo<DocScope | null>(
    () =>
      page
        ? {
            pageId: page.id,
            editable: false,
            shared: {
              shareId,
              pages: new Map(page.links.map((link) => [link.id, link])),
              databases: new Map(page.databases.map((database) => [database.id, database as unknown as PublicDatabase])),
              people: new Map(page.people.map((person) => [person.id, person.name])),
            },
          }
        : null,
    [page, shareId],
  );
  if (error) {
    return (
      <div className="gate"><div className="frame">
        <div className="brand"><Logo size={30} />Mindframe</div>
        <h1>Nothing to see here</h1>
        <p>This page is not public any more, or the link is not complete. Ask the person who sent it for a new one.</p>
        <Link className="button" to="/">Go to sign-in</Link>
      </div></div>
    );
  }
  if (!page || !scope) return <div className="center"><div className="spinner" /></div>;
  const cover = coverStyle(page.cover, (id) => `/files/${id}?share=${shareId}`);
  return (
    <DocScopeContext value={scope}>
      <div className="public">
        <header className="topbar">
          <Logo size={18} />
          <nav className="crumbs" aria-label="Breadcrumb">
            {page.breadcrumb.map((entry) => (
              <span key={entry.id} style={{ display: "contents" }}>
                <Link to={`/s/${shareId}/${entry.id}`}><span className="text">{titleOf(entry)}</span></Link>
                <span className="slash">/</span>
              </span>
            ))}
            <span><PageIcon page={page} size={15} /><span className="text">{titleOf(page)}</span></span>
          </nav>
          <IconButton label="Find in page" keys={`${modifier}F`} onClick={() => find.current?.()}><TextSearch size={17} /></IconButton>
        </header>
        <div className="scroll">
          <FindInPage key={page.id} ref={find} />
          {cover && <div className="cover" style={cover} />}
          <article className={`page ${page.fullWidth || page.kind === "database" ? "wide" : ""} ${page.smallText ? "small-text" : ""} ${cover ? "with-cover" : ""}`}>
            <header className="page-header">
              {page.icon && <span className="big-icon">{page.icon}</span>}
              <h1 className="title">{titleOf(page)}</h1>
            </header>
            {page.kind === "database" ? (
              <Suspense><InlineDatabase id={page.id} bare /></Suspense>
            ) : page.index ? (
              <IndexTree id={page.id} pages={page.index} />
            ) : (
              <StaticDocument key={page.id} body={page.body as JsonNode} />
            )}
          </article>
        </div>
      </div>
    </DocScopeContext>
  );
}
