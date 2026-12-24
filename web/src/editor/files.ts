import { Extension, type Editor } from "@tiptap/core";
import { DOMParser as SchemaParser, Fragment, type Node, type ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { uploadFile } from "../lib/api.ts";
import { toast } from "../ui/toast.tsx";

/** Images every browser can show. Others, such as HEIC and TIFF, are added as files. */
const SHOWN = /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/;

/**
 * Where something goes once it is uploaded: at a block, found again by its id. Positions would not do,
 * because edits by other people replace the document while the upload is running.
 */
type Place = { block: string } | "start" | "end";

interface Waiting {
  key: string;
  place: Place;
  label: string;
}
const waitingKey = new PluginKey<Waiting[]>("uploads");

function placeAt($position: ResolvedPos): Place {
  for (let depth = $position.depth; depth > 0; depth--) {
    const id = $position.node(depth).attrs.id as string | null;
    if (id) return { block: id };
  }
  const before = $position.nodeBefore?.attrs.id as string | null | undefined;
  return before ? { block: before } : $position.pos === 0 ? "start" : "end";
}

/** The nearest position to a place where these blocks may stand. */
function positionOf(state: EditorState, place: Place, blocks: readonly Node[]): number {
  const { doc } = state;
  if (place === "start") return 0;
  let found: { node: Node; position: number } | undefined;
  if (place !== "end") {
    doc.descendants((node, position) => {
      if (!found && node.attrs.id === place.block) found = { node, position };
      return !found;
    });
  }
  if (!found) return doc.content.size;
  const { node, position } = found;
  const fits = (at: number) => {
    const $at = doc.resolve(at);
    return $at.parent.canReplace($at.index(), $at.index(), Fragment.from(blocks));
  };
  // Above an empty line, so that it stays free for writing on.
  if (node.type.name === "paragraph" && !node.content.size && fits(position)) return position;
  const $position = doc.resolve(position);
  if (fits(position + node.nodeSize)) return position + node.nodeSize;
  for (let depth = $position.depth; depth > 0; depth--) if (fits($position.after(depth))) return $position.after(depth);
  return doc.content.size;
}

/** Shows what is being uploaded at the place where it will appear. Only this person sees it. */
export const Uploads = Extension.create({
  name: "uploads",
  addProseMirrorPlugins: () => [
    new Plugin<Waiting[]>({
      key: waitingKey,
      state: {
        init: () => [],
        apply: (tr, value) => {
          const change = tr.getMeta(waitingKey) as { key: string; waiting?: Waiting } | undefined;
          if (!change) return value;
          return [...value.filter((entry) => entry.key !== change.key), ...(change.waiting ? [change.waiting] : [])];
        },
      },
      props: {
        decorations: (state) => {
          const all = waitingKey.getState(state) ?? [];
          if (!all.length) return null;
          const block = state.schema.nodes.fileBlock!.create();
          return DecorationSet.create(
            state.doc,
            all.map(({ key, place, label }) =>
              Decoration.widget(
                positionOf(state, place, [block]),
                () => {
                  const element = document.createElement("div");
                  element.className = "block-empty uploading";
                  element.contentEditable = "false";
                  const spinner = document.createElement("span");
                  spinner.className = "spinner";
                  element.append(spinner, label);
                  return element;
                },
                { key: `${key}:${label}`, side: -1 },
              ),
            ),
          );
        },
      },
    }),
  ],
});

/** Run an upload with a note in the page, and keep the browser from closing the tab without asking. */
async function whileWaiting(editor: Editor, work: (show: (place: Place, label: string) => void) => Promise<void>): Promise<void> {
  const key = crypto.randomUUID();
  const update = (waiting?: Waiting) => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(waitingKey, { key, waiting }).setMeta("addToHistory", false));
  };
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("beforeunload", warn);
  try {
    await work((place, label) => update({ key, place, label }));
  } finally {
    window.removeEventListener("beforeunload", warn);
    update();
  }
}

/** Upload files and add them as blocks: where the cursor is, at a position, or at the start of the page. */
export function addFiles(editor: Editor, pageId: string, files: File[], where?: number | "start"): Promise<void> {
  const { doc, selection } = editor.state;
  let place = where === "start" ? where : placeAt(where === undefined ? selection.$to : doc.resolve(where));
  return whileWaiting(editor, async (show) => {
    for (const [index, file] of files.entries()) {
      show(place, `Uploading ${file.name}${files.length > 1 ? ` (${index + 1} of ${files.length})` : ""}`);
      try {
        const saved = await uploadFile(file, pageId);
        if (editor.isDestroyed) return toast(`${file.name} was not added, because you left the page during the upload.`, { bad: true });
        const id = crypto.randomUUID();
        const { imageBlock, fileBlock } = editor.schema.nodes;
        const block = SHOWN.test(saved.mime)
          ? imageBlock!.create({ id, fileid: saved.id })
          : fileBlock!.create({ id, fileid: saved.id, name: saved.name, size: saved.size, mime: saved.mime });
        editor.view.dispatch(editor.state.tr.insert(positionOf(editor.state, place, [block]), block));
        place = { block: id };
      } catch (error) {
        toast(`${file.name}: ${(error as Error).message}`, { bad: true });
      }
    }
  });
}

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

/** Files on the clipboard that are meant as files, and not as a picture of copied text or cells. */
export function pastedFiles(data: DataTransfer | null): File[] {
  const files = [...(data?.files ?? [])];
  const html = data?.getData("text/html");
  if (!files.length || !html) return files;
  // "Copy image" gives the image together with a bit of HTML around its address.
  const page = parse(html);
  page.querySelectorAll("style, script, title").forEach((element) => element.remove());
  const isImage = !page.body.textContent!.trim() && !page.querySelector("table, [data-block]") && page.images.length <= 1;
  return isImage ? files : [];
}

function fromDataUrl(url: string): File | null {
  const match = /^data:(image\/[\w.+-]+)((?:;[^;,]*)*),(.*)$/s.exec(url);
  if (!match) return null;
  try {
    const encoded = match[2]!.endsWith(";base64");
    const bytes = encoded ? Uint8Array.from(atob(match[3]!.replace(/\s/g, "")), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(match[3]!));
    return new File([bytes], `image.${match[1]!.slice(6).replace(/\+.*/, "")}`, { type: match[1]! });
  } catch {
    return null;
  }
}

/**
 * Turn the images in pasted HTML into image blocks. Those on the web keep their address,
 * and those that came along inside the HTML are returned to be uploaded.
 */
function prepare(html: string, keepEmbedded = true): { html: string; embedded: { id: string; file: File }[]; lost: number } {
  const embedded: { id: string; file: File }[] = [];
  let lost = 0;
  if (!/<img\b/i.test(html)) return { html, embedded, lost };
  const page = parse(html);
  for (const image of [...page.images]) {
    const source = image.getAttribute("src") ?? "";
    const small = [image.getAttribute("width"), image.getAttribute("height")].some((size) => size && parseFloat(size) <= 32);
    const block = page.createElement("div");
    block.dataset.block = "imageBlock";
    if (small) {
      // An emoji, an icon or a tracking pixel.
      image.replaceWith(image.alt);
      continue;
    }
    if (/^https:\/\//i.test(source)) {
      block.dataset.url = source;
    } else {
      const file = keepEmbedded ? fromDataUrl(source) : null;
      if (!file) {
        lost++;
        image.remove();
        continue;
      }
      const id = crypto.randomUUID();
      embedded.push({ id, file });
      block.dataset.fileid = id;
    }
    image.replaceWith(block);
  }
  return { html: page.body.innerHTML, embedded, lost };
}

/** For HTML that the editor pastes by itself. */
export const preparePastedHtml = (html: string): string => prepare(html, false).html;

/** Paste HTML that carries its images with it. Returns false when it has none, and the editor can go on. */
export function pasteWithImages(editor: Editor, pageId: string, original: string): boolean {
  const { html, embedded, lost } = prepare(original);
  if (lost) toast(lost === 1 ? "One image could not be pasted. Copy it by itself, or add it as a file." : `${lost} images could not be pasted. Copy them one by one, or add them as files.`, { bad: true });
  if (!embedded.length) return false;
  const place = placeAt(editor.state.selection.$to);
  void whileWaiting(editor, async (show) => {
    const page = parse(html);
    for (const [index, { id, file }] of embedded.entries()) {
      show(place, `Uploading images (${index + 1} of ${embedded.length})`);
      const block = page.querySelector<HTMLElement>(`[data-fileid="${id}"]`)!;
      try {
        block.dataset.fileid = (await uploadFile(file, pageId)).id;
      } catch (error) {
        block.remove();
        toast(`An image could not be pasted. ${(error as Error).message}`, { bad: true });
      }
    }
    if (editor.isDestroyed) return toast("The text was not pasted, because you left the page during the upload.", { bad: true });
    const { content } = SchemaParser.fromSchema(editor.schema).parse(page.body);
    editor.view.dispatch(editor.state.tr.insert(positionOf(editor.state, place, content.content), content));
  });
  return true;
}
