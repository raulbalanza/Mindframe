import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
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
  ["skip", "Leave them out", "The result lists what was left out."],
];

function SectionSelect({ value, disabled, onChange }: { value: string | undefined; disabled?: boolean; onChange: (id: string) => void }) {
  const places = usePlaces();
  return (
    <label className="field">
      <span>Import into the section</span>
      <select className="input" value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {places.map((place) => <option key={place.id} value={place.id}>{place.id === "private" ? "Private (only you)" : place.name}</option>)}
      </select>
    </label>
  );
}

export function ImportFiles() {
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

export function ImportFromOutline() {
  const privateSpace = usePrivateSpace();
  const sections = useSections();
  const [target, setTarget] = useState<string | null>(null);
  const section = target === "private" && privateSpace ? target : (sections.find(({ id }) => id === target) ?? sections[0])?.id;
  const [picked, setPicked] = useState<Choice | null>(null);
  // In the private section nothing can be open to the workspace.
  const choices = CHOICES.filter(([choice]) => (choice === "private" ? privateSpace : choice !== "workspace" || section !== "private"));
  // The one that shows nothing to anybody new.
  const choice = choices.find(([entry]) => entry === picked)?.[0] ?? choices.find(([entry]) => entry !== "workspace")![0];
  const [sent, setSent] = useState(0);
  const options = api.imports.status.queryOptions();
  const { data: status } = useQuery({ ...options, refetchInterval: ({ state }) => (state.data?.state === "running" ? 700 : false) });
  const upload = useMutation({
    mutationFn: (file: File) => {
      setSent(0);
      return sendBackup(file, { private: choice, section: section ?? "workspace" }, setSent);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: options.queryKey }),
    meta: { quiet: true },
  });
  const running = status?.state === "running";
  const finished = status?.state === "done";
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
  if (upload.isPending) step = sent < 1 ? { label: "Sending the backup. Keep this tab open.", share: sent } : { label: "Reading the backup" };
  else if (running) {
    const { phase, done, total } = status;
    const share = total ? done / total : undefined;
    if (phase === "pages") step = { label: total ? `Converting pages: ${number(done)} of ${number(total)}` : "Reading the backup", share };
    else if (phase === "files") step = { label: `Storing files: ${number(done)} of ${number(total)}`, share };
    else step = { label: "Saving everything" };
  }

  return (
    <>
      <section>
        <h2>Import from Outline</h2>
        <ol className="steps">
          <li>Invite your team here first. Pages and mentions are matched to people by their email address, and only while importing.</li>
          <li>In Outline, open <b>Settings, Export</b> and export the workspace as <b>JSON</b>. Include attachments, and private collections if you want them.</li>
          <li>Choose the zip file you get, without unpacking it.</li>
        </ol>
        <SectionSelect value={section} disabled={!!step} onChange={setTarget} />
        {section === "private" && <p className="hint">Only you can see the imported pages, until you share them or move them to another section.</p>}
        <fieldset className="choices" disabled={!!step}>
          <legend>Private collections</legend>
          <p className="hint">In Outline, these have “No access” as their default. The export does not say who was invited to them.</p>
          {choices.map(([value, label, hint]) => (
            <label key={value}>
              <input type="radio" name="private-collections" value={value} checked={choice === value} onChange={() => setPicked(value)} />
              <span>{label}<small className="hint">{hint}</small></span>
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
            Choose the backup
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
        {!step && !upload.isError && status?.state === "failed" && <p className="error" role="alert">{status.message}</p>}
        <p className="hint">Every collection becomes a page, with its documents below it. Comments and old versions are not part of an Outline export.</p>
      </section>
      {!step && !upload.isError && finished && (
        <section>
          <h2>Imported {pagesText(status.result.pages)}{status.result.files > 0 && ` and ${status.result.files === 1 ? "1 file" : `${number(status.result.files)} files`}`}</h2>
          <ul className="imported">
            {status.result.collections.map((page) => (
              <li key={page.id}>
                <Link to={`/p/${page.id}`}>
                  <PageIcon page={{ ...page, kind: "page" }} />
                  <span>{page.title || "Untitled"}</span>
                </Link>
                <small className="hint">{page.pages === 0 ? "empty" : pagesText(page.pages)}{page.private && ", private"}</small>
              </li>
            ))}
          </ul>
          {status.result.notes.length > 0 && (
            <>
              <p>Some things need your attention:</p>
              <ul className="notes">
                {status.result.notes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
