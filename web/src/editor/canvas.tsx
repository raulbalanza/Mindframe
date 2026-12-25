import { Excalidraw, exportToSvg, loadFromBlob, MainMenu, restore } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, LibraryItems } from "@excalidraw/excalidraw/types";
import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorText, ExplainedError, uploadFile } from "../lib/api.ts";
import { stored, theme } from "../lib/store.ts";
import { Confirm } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import type { DrawingScreenProps } from "./drawing.tsx";
import { positionOf } from "./files.ts";

const PLAIN = "#ffffff";
const SVG = "image/svg+xml";
/** Shapes this person keeps for later, in this browser. */
const library = stored<LibraryItems>("drawing-library", []);

type Elements = ReturnType<ExcalidrawImperativeAPI["getSceneElements"]>;
/** Changes with every edit, also with undone ones. */
const signature = (elements: Elements, background: string) => elements.map((element) => `${element.id}:${element.version}:${element.versionNonce}`).join() + background;

async function load(fileid: string): Promise<ExcalidrawInitialDataState> {
  const response = await fetch(`/files/${fileid}`);
  if (!response.ok) throw new ExplainedError("The drawing could not be loaded. Close it and try again.");
  try {
    const { elements, appState, files } = await loadFromBlob(new Blob([await response.blob()], { type: SVG }), null, null);
    return { elements, appState: { viewBackgroundColor: appState.viewBackgroundColor }, files, scrollToContent: true };
  } catch {
    throw new ExplainedError("This file does not contain a drawing that can be opened.");
  }
}

/** The picture that the page shows, with the drawing itself inside. */
async function toFile(api: ExcalidrawImperativeAPI): Promise<File> {
  const appState = api.getAppState();
  const svg = await exportToSvg({
    elements: api.getSceneElements(),
    // Without a background of its own, the drawing sits on the paper of the page.
    appState: { ...appState, exportEmbedScene: true, exportWithDarkMode: false, exportBackground: appState.viewBackgroundColor !== PLAIN },
    files: api.getFiles(),
    exportPadding: 12,
  });
  return new File([svg.outerHTML], "Drawing.excalidraw.svg", { type: SVG });
}

export default function Canvas({ pageId, request, editable, editor, onClose }: DrawingScreenProps) {
  const [scene, setScene] = useState<ExcalidrawInitialDataState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(request.edit);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const original = useRef("");
  const chosen = theme.use();
  const dark = chosen === "dark" || (chosen === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

  useEffect(() => {
    const start = (data: ExcalidrawInitialDataState) => {
      // The way Excalidraw reads it, so that merely opening a drawing does not count as a change.
      const { elements, appState } = restore(data as Parameters<typeof restore>[0], null, null);
      original.current = signature(elements as Elements, appState.viewBackgroundColor ?? PLAIN);
      setScene({ ...data, elements, libraryItems: library.get() });
    };
    if (request.fileid) load(request.fileid).then(start, (error) => setProblem(errorText(error)));
    else start({ elements: [], appState: { viewBackgroundColor: PLAIN } });
  }, []);

  const isChanged = () => !!api.current && signature(api.current.getSceneElements(), api.current.getAppState().viewBackgroundColor) !== original.current;

  const save = async (canvas: ExcalidrawImperativeAPI) => {
    const target = () => {
      const current = editor.current;
      if (!current || current.isDestroyed || !current.isEditable) {
        throw new ExplainedError("This page can no longer be changed. To keep the drawing, save it as a file from the menu at the top left.");
      }
      return current;
    };
    target();
    const elements = canvas.getSceneElements();
    const file = elements.length ? await uploadFile(await toFile(canvas), pageId) : null;
    const drawn = {
      fileid: file?.id ?? null,
      text: elements.flatMap((element) => (element.type === "text" ? element.text : [])).join("\n").slice(0, 5000),
      photos: elements.some((element) => element.type === "image") || null,
    };
    const { view, state, schema } = target();
    let place: { position: number; attrs: Record<string, unknown> } | undefined;
    state.doc.descendants((node, position) => {
      if (node.type.name === "drawing" && node.attrs.id === request.block) place = { position, attrs: node.attrs };
      return !place;
    });
    if (place && place.attrs.fileid === request.fileid) {
      view.dispatch(state.tr.setNodeMarkup(place.position, undefined, { ...place.attrs, ...drawn }));
      return;
    }
    // Somebody else was faster. Neither of the two drawings may get lost.
    const copy = schema.nodes.drawing!.create({ id: crypto.randomUUID(), ...drawn });
    view.dispatch(state.tr.insert(positionOf(state, { block: request.block }, [copy]), copy));
    toast(place ? "Somebody else changed this drawing in the meantime. Yours was added below it." : "Somebody else removed this drawing in the meantime. Yours was added to the end of the page.");
  };

  const finish = async () => {
    if (saving) return;
    if (!editing || !isChanged()) return onClose();
    setSaving(true);
    try {
      await save(api.current!);
      onClose();
    } catch (error) {
      setSaving(false);
      toast(errorText(error), { bad: true });
    }
  };
  const cancel = () => (isChanged() ? setDiscarding(true) : onClose());

  const latest = useRef({ finish, isChanged, editing });
  latest.current = { finish, isChanged, editing };
  useEffect(() => {
    const back = () => {
      // Stay until the drawing is saved.
      history.pushState(history.state, "");
      void latest.current.finish();
    };
    const warn = (event: BeforeUnloadEvent) => {
      if (latest.current.editing && latest.current.isChanged()) event.preventDefault();
    };
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !latest.current.editing) void latest.current.finish();
    };
    window.addEventListener("popstate", back);
    window.addEventListener("beforeunload", warn);
    window.addEventListener("keydown", leave, true);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("keydown", leave, true);
    };
  }, []);

  return (
    <>
      <header>
        <strong>{editing ? "Edit drawing" : "Drawing"}</strong>
        {editing ? (
          <>
            <button type="button" className="button quiet" disabled={saving} onClick={cancel}>Cancel</button>
            <button type="button" className="button primary" disabled={saving || !scene} onClick={() => void finish()}>{saving ? "Saving…" : "Done"}</button>
          </>
        ) : (
          <>
            {editable && scene && <button type="button" className="button" onClick={() => setEditing(true)}><Pencil size={14} />Edit drawing</button>}
            <button type="button" className="button primary" onClick={onClose}>Close</button>
          </>
        )}
      </header>
      <div className="canvas" inert={saving}>
        {problem ? (
          <div className="plain"><p role="alert">{problem}</p></div>
        ) : scene ? (
          <Excalidraw
            initialData={scene}
            excalidrawAPI={(next) => (api.current = next)}
            viewModeEnabled={!editing}
            theme={dark ? "dark" : "light"}
            autoFocus
            aiEnabled={false}
            onLibraryChange={(items) => library.set(items)}
            UIOptions={{ canvasActions: { toggleTheme: false, saveToActiveFile: false } }}
          >
            <MainMenu>
              {editing && <MainMenu.DefaultItems.LoadScene />}
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.Help />
              {editing && <MainMenu.DefaultItems.ClearCanvas />}
              {editing && <MainMenu.Separator />}
              {editing && <MainMenu.DefaultItems.ChangeCanvasBackground />}
            </MainMenu>
          </Excalidraw>
        ) : (
          <div className="center"><div className="spinner" /></div>
        )}
      </div>
      <Confirm open={discarding} title="Discard your changes?" text="The drawing stays as it was before you opened it." action="Discard changes" onClose={() => setDiscarding(false)} onConfirm={onClose} />
    </>
  );
}
