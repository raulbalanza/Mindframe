import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { useMutation } from "@tanstack/react-query";
import { isChangeOrigin, Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { UniqueID } from "@tiptap/extension-unique-id";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { Extensions } from "@tiptap/core";
import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import * as Y from "yjs";
import { colorFor } from "../../../shared/colors.ts";
import type { JsonNode } from "../../../shared/editor/json.ts";
import { fromMarkdown } from "../../../shared/editor/markdown.ts";
import * as schema from "../../../shared/editor/schema.ts";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { api } from "../lib/api.ts";
import { useMe } from "../lib/session.tsx";
import { blockViews } from "./blocks.tsx";
import type { EditorActions } from "./commands.ts";
import { anchorForSelection, CommentHighlights, showThreads, type Anchor, type AnchoredThread } from "./comments.ts";
import { DrawingContext, type DrawingRequest } from "./context.tsx";
import { DrawingScreen } from "./drawing.tsx";
import { addFiles, pastedFiles, pasteWithImages, preparePastedHtml, Uploads } from "./files.ts";
import { followLink, keepsSelection } from "./links.ts";
import { MentionMenu, SlashMenu } from "./menus.tsx";
import { BlockHandle, TableTools, Toolbar } from "./toolbar.tsx";

const baseExtensions: Extensions = [
  StarterKit.configure({ ...schema.starterOptions, codeBlock: false, trailingNode: { notAfter: ["paragraph"] }, dropcursor: { color: "var(--accent)", width: 2 } }),
  ...schema.taskExtensions,
  ...schema.tableExtensions,
  Details.configure({ persist: false }),
  DetailsSummary,
  DetailsContent,
  schema.Columns,
  schema.Column,
  schema.Ink,
  schema.Wash,
  schema.BlockAttributes,
  ...blockViews,
];

/** A document that is only shown: a public page or an old version. */
export function StaticDocument({ body }: { body: JsonNode }) {
  const editor = useEditor({ extensions: baseExtensions, content: body, editable: false, immediatelyRender: true }, [body]);
  return <EditorContent editor={editor} className="document" />;
}

let socket: HocuspocusProviderWebsocket | undefined;
const sharedSocket = () => (socket ??= new HocuspocusProviderWebsocket({ url: `${location.origin.replace(/^http/, "ws")}/live/doc` }));

export interface Presence {
  id: string;
  name: string;
}
export type Connection = "connecting" | "live" | "offline" | "denied";

interface LiveProps {
  pageId: string;
  editable: boolean;
  canComment: boolean;
  threads: AnchoredThread[];
  activeThread: string | null;
  onOpenThread: (id: string) => void;
  onComment: (draft: { anchor: Anchor; quote: string }) => void;
  onPresence: (people: Presence[]) => void;
  onConnection: (state: Connection) => void;
  onEditor?: (editor: Editor | null) => void;
  placeholder: ReactNode;
}

export function LiveDocument(props: LiveProps) {
  const { pageId, onPresence, onConnection } = props;
  const [session, setSession] = useState<{ provider: HocuspocusProvider; document: Y.Doc } | null>(null);
  const [ready, setReady] = useState(false);
  const report = useRef({ onPresence, onConnection });
  report.current = { onPresence, onConnection };

  useEffect(() => {
    const document = new Y.Doc();
    const websocketProvider = sharedSocket();
    let retry: number | undefined;
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: pageId,
      document,
      token: "cookie",
      onSynced: () => {
        setReady(true);
        report.current.onConnection("live");
      },
      onAuthenticationFailed: () => report.current.onConnection("denied"),
      onStatus: ({ status }) => status !== "connected" && report.current.onConnection("offline"),
      onClose: () => {
        // The server drops a document when its permissions change. The socket is
        // still up, so the document has to be opened again by hand.
        window.clearTimeout(retry);
        retry = window.setTimeout(() => {
          if (websocketProvider.status !== "connected") return;
          provider.detach();
          provider.attach();
        }, 150);
      },
      onAwarenessChange: ({ states }) => {
        const people = new Map<string, Presence>();
        for (const state of states) {
          const user = (state as { user?: Presence }).user;
          if (user?.id) people.set(user.id, { id: user.id, name: user.name });
        }
        report.current.onPresence([...people.values()]);
      },
    });
    provider.attach();
    report.current.onConnection("connecting");
    setSession({ provider, document });
    return () => {
      window.clearTimeout(retry);
      provider.destroy();
      document.destroy();
      setSession(null);
      setReady(false);
      report.current.onPresence([]);
    };
  }, [pageId]);

  // Do not lose the last words when the tab closes while they are on their way.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (session?.provider.hasUnsyncedChanges) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [session]);

  // Drawings are edited out here, so that nothing that happens to the text or its block can close them.
  const editor = useRef<Editor | null>(null);
  const [drawing, setDrawing] = useState<DrawingRequest | null>(null);
  const openDrawing = useCallback((request: DrawingRequest) => {
    // An entry of its own, so that the back button leaves the drawing and not the page.
    history.pushState(history.state, "");
    setDrawing(request);
  }, []);

  return (
    <DrawingContext value={openDrawing}>
      {session && ready ? (
        <Editing key={`${pageId}:${props.editable}`} {...props} {...session} onEditor={(next) => { editor.current = next; props.onEditor?.(next); }} />
      ) : props.placeholder}
      {drawing && (
        <DrawingScreen
          key={drawing.block}
          pageId={pageId}
          request={drawing}
          editable={props.editable}
          editor={editor}
          onClose={() => {
            setDrawing(null);
            history.back();
          }}
        />
      )}
    </DrawingContext>
  );
}

const LOOKS_LIKE_MARKDOWN = /^(#{1,3} |[-*+] |\d+\. |> |```|\|.+\|)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:/m;

function Editing({ pageId, editable, canComment, threads, activeThread, onOpenThread, onComment, onEditor, provider, document }: LiveProps & { provider: HocuspocusProvider; document: Y.Doc }) {
  const me = useMe();
  const navigate = useNavigate();
  const { hash, key } = useLocation();
  const create = useMutation(api.pages.create.mutationOptions());
  const openDrawing = use(DrawingContext);
  const actions = useRef<EditorActions>(null!);
  actions.current = {
    pageId,
    createPage: (kind) => create.mutateAsync({ parentId: pageId, kind }).then((page) => page.id, () => null),
    openPage: (id) => navigate(`/p/${id}`),
    draw: (block) => openDrawing?.({ block, fileid: null, edit: true }),
  };
  const openThread = useRef(onOpenThread);
  openThread.current = onOpenThread;

  const extensions = useMemo(
    () => [
      ...baseExtensions,
      Collaboration.configure({ document }),
      CollaborationCaret.configure({
        provider,
        user: { id: me.id, name: me.name, color: colorFor(me.id) },
        render: (user) => {
          const caret = window.document.createElement("span");
          caret.className = "caret";
          caret.dataset.color = String(user.color);
          const label = window.document.createElement("span");
          label.textContent = String(user.name);
          caret.append(label);
          return caret;
        },
        selectionRender: (user) => ({ class: "remote-selection", "data-wash": String(user.color) }),
      }),
      CommentHighlights((id) => openThread.current(id)),
      ...(editable
        ? [
            UniqueID.configure({ types: schema.BLOCKS_WITH_ID, attributeName: "id", generateID: () => crypto.randomUUID(), filterTransaction: (tr) => !isChangeOrigin(tr) }),
            Placeholder.configure({
              includeChildren: true,
              placeholder: ({ node, editor }) => {
                if (node.type.name === "heading") return `Heading ${node.attrs.level}`;
                if (node.type.name === "detailsSummary") return "Toggle";
                if (node.type.name !== "paragraph") return "";
                return editor.isEmpty ? "Write something, or press / for blocks" : "Press / for blocks";
              },
            }),
            SlashMenu(() => actions.current),
            MentionMenu,
            Uploads,
          ]
        : []),
    ],
    [document, provider, editable, me.id, me.name],
  );

  const editor: Editor = useEditor(
    {
      extensions,
      editable,
      immediatelyRender: true,
      editorProps: {
        attributes: { "aria-label": "Page text", role: "textbox", "aria-multiline": "true" },
        transformPastedHTML: preparePastedHtml,
        handleDOMEvents: {
          click: (view, event) => followLink(view, event, navigate),
          // While all lines are empty, Chrome puts the first letter into the first one, wherever the cursor is.
          beforeinput: (view, event) => {
            const { selection, tr } = view.state;
            if (event.inputType !== "insertText" || !event.data || !event.cancelable || event.isComposing || !selection.empty || !selection.$from.parent.isTextblock || selection.$from.parent.content.size) return false;
            event.preventDefault();
            view.dispatch(tr.insertText(event.data).scrollIntoView());
            return true;
          },
        },
        handleClick: (view, _position, event) => keepsSelection(view, event),
        handlePaste: (_view, event) => {
          const files = pastedFiles(event.clipboardData);
          if (files.length) {
            void addFiles(editor, pageId, files);
            return true;
          }
          const html = event.clipboardData?.getData("text/html");
          if (html && !editor.isActive("codeBlock") && pasteWithImages(editor, pageId, html)) return true;
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (html || editor.isActive("codeBlock") || !LOOKS_LIKE_MARKDOWN.test(text)) return false;
          return editor.commands.insertContent(fromMarkdown(text).content ?? []);
        },
        handleDrop: (view, event, _slice, moved) => {
          const files = pastedFiles(event.dataTransfer);
          if (moved || !files.length) return false;
          event.preventDefault();
          const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.doc.content.size;
          void addFiles(editor, pageId, files, position);
          return true;
        },
      },
    },
    [extensions],
  );

  useEffect(() => {
    onEditor?.(editor);
    return () => onEditor?.(null);
  }, [editor]);

  const threadKey = threads.map((thread) => thread.id).join();
  useEffect(() => {
    if (!editor.isDestroyed) showThreads(editor, threads, activeThread);
  }, [editor, threadKey, activeThread]);

  // A link to one block scrolls to it.
  useEffect(() => {
    const id = hash.slice(1);
    if (!/^[\w-]+$/.test(id)) return;
    const target = editor.view.dom.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    target.classList.add("pointed-at");
    const timer = setTimeout(() => target.classList.remove("pointed-at"), 2000);
    return () => {
      clearTimeout(timer);
      target.classList.remove("pointed-at");
    };
  }, [editor, hash, key]);

  const comment = () => {
    const anchor = anchorForSelection(editor);
    const { from, to } = editor.state.selection;
    if (anchor) onComment({ anchor, quote: editor.state.doc.textBetween(from, to, " ", " ").slice(0, 300) });
  };

  return (
    <>
      <Toolbar editor={editor} onComment={canComment ? comment : undefined} />
      {editable && <BlockHandle editor={editor} pageId={pageId} />}
      {editable && <TableTools editor={editor} />}
      <EditorContent editor={editor} className="document" />
    </>
  );
}
