import { useState } from "react";
import { Switch } from "../ui/kit.tsx";

/** For administrators: everything in one file, in the format that `docs/export-format.md` describes. */
export function Export() {
  const [includePrivate, setIncludePrivate] = useState(false);
  return (
    <section>
      <h2>Export the workspace</h2>
      <p>You get a zip file with all pages, databases, comments and files, also from the archive. Another Mindframe can import it, and so can other software: how to read it is described in the file itself.</p>
      <div className="setting">
        <div><span className="label">Include private pages</span><p className="hint">Your own and those shared with you. Private pages that you cannot open are never in the export.</p></div>
        <Switch label="Include private pages" checked={includePrivate} onChange={setIncludePrivate} />
      </div>
      <a className="button primary" href={`/export/workspace${includePrivate ? "?private=1" : ""}`} download>Export workspace</a>
      <p className="hint">The names and email addresses of all people are in the file, so that their pages can be matched to them. Passwords, old versions of pages, the trash and public links are not. To get Markdown and CSV files of a single page, use <b>Export</b> in its menu.</p>
    </section>
  );
}
