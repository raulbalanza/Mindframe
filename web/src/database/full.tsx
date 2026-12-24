import { errorText } from "../lib/api.ts";
import { SourceContext, useDatabaseSource } from "./source.tsx";
import { DatabaseViews } from "./views.tsx";

export default function FullDatabase({ id }: { id: string }) {
  const { source, error } = useDatabaseSource(id);
  if (!source) return error ? <p className="error">{errorText(error)}</p> : <div className="center"><div className="spinner" /></div>;
  return <SourceContext value={source}><DatabaseViews /></SourceContext>;
}
