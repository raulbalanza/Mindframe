import { Link } from "react-router";
import { useDocScope, usePageHref } from "../editor/context.tsx";
import { titleOf } from "../lib/format.ts";
import { PageIcon } from "../ui/kit.tsx";
import { SourceContext, useDatabaseSource } from "./source.tsx";
import { DatabaseViews } from "./views.tsx";

/** A database inside the text of a page. `bare` leaves out the title. */
export default function InlineDatabase({ id, bare }: { id: string | null; bare?: boolean }) {
  const { source, error } = useDatabaseSource(id);
  const href = usePageHref();
  // A public page brings its databases along; one that is missing is not shared.
  const { shared } = useDocScope();
  if (!source) return error || !id || shared ? <p className="gone">This database is not available</p> : <div className="spinner" />;
  return (
    <SourceContext value={source}>
      <div className="inline-database">
        {!bare && <Link className="inline-title" to={href(source.id)} draggable={false}><PageIcon page={{ icon: source.icon, kind: "database" }} size={18} /><span>{titleOf(source)}</span></Link>}
        <DatabaseViews />
      </div>
    </SourceContext>
  );
}
