import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { ImportResult } from "../../../server/imports/write.ts";
import { useImport } from "../lib/actions.ts";
import { api, errorText, queryClient, sendBackup } from "../lib/api.ts";
import { usePlaces, usePrivateSpace, useSections } from "../lib/session.tsx";
import { PageIcon } from "../ui/kit.tsx";

const number = (value: number) => value.toLocaleString();
const pagesText = (count: number) => (count === 1 ? "1 page" : `${number(count)} pages`);

type Choice = "private" | "workspace" | "skip";
const CHOICES: [Choice, string, string][] = [
  ["private", "Keep them private", "Only you can see them, until you share them."],
  ["workspace", "Open them to the workspace", "Every member can read and edit them, in the section chosen above."],
  ["skip", "Leave them out", "The result says what was left out."],
];

type Source = "mindframe" | "notion" | "outline";
/** `sections` is for exports that say which section a page was in, `choices` for what differs in the words above. */
const SOURCES: Record<Source, { name: string; hint: string; file: string; steps: ReactNode[]; secrets: string; about: string; after: string; sections?: boolean; choices?: Partial<Record<Choice, string>> }> = {
  mindframe: {
    name: "Mindframe",
    hint: "Everything from the export of another workspace.",
    file: "export",
    steps: [
      "Invite your team here first, with the same email addresses. People are matched by them, and only while importing.",
      <>In the other Mindframe, open <b>Workspace settings, Export</b> and export the workspace. Include private pages if you want them.</>,
      "Choose the zip file you get, without unpacking it.",
    ],
    secrets: "Private pages",
    about: "The export has only those that the person who exported could open, and only when they chose so.",
    after: "Pages keep their authors, dates, sharing and comments. Comments show the text they are about, but no longer mark it in the page. The name, icon and other settings of this workspace stay as they are.",
    sections: true,
    choices: {
      private: "They go back to the people they belong to. Those of people without an account here become yours.",
      workspace: "Every member can read and edit them.",
    },
  },
  notion: {
    name: "Notion",
    hint: "Pages, databases and files from an HTML export.",
    file: "export",
    steps: [
      "Invite your team here first, with the same names as in Notion. People are matched by their name, and only while importing.",
      <>In Notion, open <b>Settings, General</b> and choose <b>Export all workspace content</b>. For a part of it, use <b>Export</b> in the menu of a page, with its subpages.</>,
      <>Choose <b>HTML</b> as the format and <b>Everything</b> as the content. Leave comments out.</>,
      "Choose the zip file you get here, without unpacking it.",
    ],
    secrets: "Private pages",
    about: "Notion exports them in a folder called “Private & Shared”, which older exports do not have. All other pages can be seen by everybody who can see the section you chose, also those of closed teamspaces.",
    after: "Teamspaces become pages, with their pages below them. Views, comments and old versions are not part of the import.",
  },
  outline: {
    name: "Outline",
    hint: "Collections, documents and attachments from a JSON export.",
    file: "backup",
    steps: [
      "Invite your team here first. Pages and mentions are matched to people by their email address, and only while importing.",
      <>In Outline, open <b>Settings, Export</b> and export the workspace as <b>JSON</b>. Include attachments, and private collections if you want them.</>,
      "Choose the zip file you get, without unpacking it.",
    ],
    secrets: "Private collections",
    about: "In Outline, these have “No access” as their default. The export does not say who was invited to them.",
    after: "Every collection becomes a page, with its documents below it. Comments and old versions are not part of an Outline export.",
  },
};

function SectionSelect({ value, disabled, same, onChange }: { value: string | undefined; disabled?: boolean; same?: boolean; onChange: (id: string) => void }) {
  const places = usePlaces();
  return (
    <label className="field">
      <span>Import into the section</span>
      <select className="input" value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {same && <option value="same">The same sections as in the export</option>}
        {places.map((place) => <option key={place.id} value={place.id}>{place.id === "private" ? "Private (only you)" : place.name}</option>)}
      </select>
    </label>
  );
}

/** First the choice of where to import from, then what that needs. It is in the address, so that the browser can go back. */
export function Import() {
  const [params, setParams] = useSearchParams();
  const from = params.get("from");
  const { data: status } = useImportStatus();
  const running = status?.state === "running" ? status.source : null;
  // An import goes on when the person leaves. Coming back leads to it.
  useEffect(() => {
    if (!from && running) setParams({ from: running }, { replace: true });
  }, [from, running, setParams]);
  if (!from) {
    const methods = [...Object.entries(SOURCES).map(([id, { name, hint }]) => [id, name, hint] as const), ["files", "Markdown or CSV files", "Files from your computer, which become pages and databases."] as const];
    return (
      <>
        <section>
          <h2 id="import-methods">Where do you want to import from?</h2>
          <ul className="methods" aria-labelledby="import-methods">
            {methods.map(([id, name, hint]) => (
              <li key={id}>
                <Link to={`?from=${id}`}>
                  <span>{name}<small className="hint">{hint}</small></span>
                  <ChevronRight size={17} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
        {status?.state === "done" && <Imported result={status.result} />}
      </>
    );
  }
  return (
    <>
      <div className="back"><Link to="?"><ArrowLeft size={15} aria-hidden /> All ways to import</Link></div>
      {Object.hasOwn(SOURCES, from) ? <ImportBackup key={from} source={from as Source} /> : <ImportFiles />}
    </>
  );
}

function useImportStatus() {
  return useQuery({ ...api.imports.status.queryOptions(), refetchInterval: ({ state }) => (state.data?.state === "running" ? 700 : false) });
}

function Imported({ result }: { result: ImportResult }) {
  return (
    <section>
      <h2>Imported {pagesText(result.pages)}{result.files > 0 && ` and ${result.files === 1 ? "1 file" : `${number(result.files)} files`}`}</h2>
      <ul className="imported">
        {result.top.map((page) => (
          <li key={page.id}>
            <Link to={`/p/${page.id}`}>
              <PageIcon page={page} />
              <span>{page.title || "Untitled"}</span>
            </Link>
            <small className="hint">{page.pages === 0 ? "nothing inside" : `${pagesText(page.pages)} inside`}{page.private && ", private"}</small>
          </li>
        ))}
      </ul>
      {result.notes.length > 0 && (
        <>
          <p>Some things need your attention:</p>
          <ul className="notes">
            {result.notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}

function ImportFiles() {
  const importFiles = useImport();
  const places = usePlaces();
  const [picked, setPicked] = useState<string | null>(null);
  const section = (places.find((place) => place.id === picked) ?? places[0])?.id;
  return (
    <section>
      <h2>Import Markdown or CSV</h2>
      <p>A Markdown file becomes a page, a CSV file becomes a database. You can choose several at once.</p>
      <SectionSelect value={section} onChange={setPicked} />
      <button type="button" className="button" disabled={!section} onClick={() => section && importFiles({ section })}>Choose files</button>
    </section>
  );
}

function ImportBackup({ source }: { source: Source }) {
  const texts = SOURCES[source];
  const privateSpace = usePrivateSpace();
  const sections = useSections();
  const [target, setTarget] = useState<string | null>(null);
  const section = texts.sections && (target === "same" || !target) ? "same" : target === "private" && privateSpace ? target : (sections.find(({ id }) => id === target) ?? sections[0])?.id;
  const [picked, setPicked] = useState<Choice | null>(null);
  // In the private section nothing can be open to the workspace.
  const choices = CHOICES.filter(([choice]) => (choice === "private" ? privateSpace : choice !== "workspace" || section !== "private"));
  // The one that shows nothing to anybody new.
  const choice = choices.find(([entry]) => entry === picked)?.[0] ?? choices.find(([entry]) => entry !== "workspace")![0];
  const [sent, setSent] = useState(0);
  const { data: status } = useImportStatus();
  const upload = useMutation({
    mutationFn: (file: File) => {
      setSent(0);
      return sendBackup(source, file, { private: choice, section: section ?? "workspace" }, setSent);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: api.imports.status.queryKey() }),
    meta: { quiet: true },
  });
  const running = status?.state === "running";
  const finished = status?.state === "done" && status.source === source;
  useEffect(() => {
    if (finished) void queryClient.invalidateQueries({ queryKey: api.pages.tree.queryKey() });
  }, [finished]);
  // The browser would drop a file that is still on its way.
  useEffect(() => {
    if (!upload.isPending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [upload.isPending]);

  let step: { label: string; share?: number } | null = null;
  if (upload.isPending) step = sent < 1 ? { label: `Sending the ${texts.file}. Keep this tab open.`, share: sent } : { label: `Reading the ${texts.file}` };
  else if (running) {
    const { phase, done, total } = status;
    const share = total ? done / total : undefined;
    if (phase === "pages") step = { label: total ? `Converting pages: ${number(done)} of ${number(total)}` : `Reading the ${texts.file}`, share };
    else if (phase === "files") step = { label: `Storing files: ${number(done)} of ${number(total)}`, share };
    else step = { label: "Saving everything" };
  }

  return (
    <>
      <section>
        <h2>Import from {texts.name}</h2>
        <ol className="steps">
          {texts.steps.map((text, index) => <li key={index}>{text}</li>)}
        </ol>
        <SectionSelect value={section} disabled={!!step} same={texts.sections} onChange={setTarget} />
        {section === "same" && <p className="hint">Sections that do not exist here are added.</p>}
        {section === "private" && <p className="hint">Only you can see the imported pages, until you share them or move them to another section.</p>}
        <fieldset className="choices" disabled={!!step}>
          <legend>{texts.secrets}</legend>
          <p className="hint">{texts.about}</p>
          {choices.map(([value, label, hint]) => (
            <label key={value}>
              <input type="radio" name="private-pages" value={value} checked={choice === value} onChange={() => setPicked(value)} />
              <span>{label}<small className="hint">{(section !== "private" && texts.choices?.[value]) || hint}</small></span>
            </label>
          ))}
        </fieldset>
        {step ? (
          <div className="import-progress" role="status">
            <span>{step.label}</span>
            <progress value={step.share} aria-label="Import" />
          </div>
        ) : (
          <label className="button primary">
            Choose the {texts.file}
            <input
              type="file"
              className="sr-only"
              accept=".zip,application/zip"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) upload.mutate(file);
              }}
            />
          </label>
        )}
        {!step && upload.isError && <p className="error" role="alert">{errorText(upload.error)}</p>}
        {!step && !upload.isError && status?.state === "failed" && status.source === source && <p className="error" role="alert">{status.message}</p>}
        <p className="hint">{texts.after}</p>
      </section>
      {!step && !upload.isError && finished && <Imported result={status.result} />}
    </>
  );
}
