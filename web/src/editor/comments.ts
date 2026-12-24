import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

export interface Anchor {
  from: Record<string, unknown>;
  to: Record<string, unknown>;
}
export interface AnchoredThread {
  id: string;
  anchor: Anchor;
}
interface CommentState {
  threads: AnchoredThread[];
  active: string | null;
  ranges: { id: string; from: number; to: number }[];
}

export const commentKey = new PluginKey<CommentState>("comments");

interface SyncState {
  doc: Y.Doc;
  type: Y.XmlFragment;
  binding: { mapping: Map<Y.AbstractType<unknown>, never> } | null;
}

/** Describe the selection in a way that survives other people's edits. */
export function anchorForSelection(editor: Editor): Anchor | null {
  const sync = ySyncPluginKey.getState(editor.state) as SyncState | undefined;
  if (!sync?.binding) return null;
  const { from, to } = editor.state.selection;
  const relative = (position: number) =>
    Y.relativePositionToJSON(absolutePositionToRelativePosition(position, sync.type, sync.binding!.mapping as never)) as Record<string, unknown>;
  return { from: relative(from), to: relative(to) };
}

function locate(threads: AnchoredThread[], sync: SyncState | undefined): CommentState["ranges"] {
  if (!sync?.binding) return [];
  const absolute = (position: Record<string, unknown>) => {
    try {
      return relativePositionToAbsolutePosition(sync.doc, sync.type, Y.createRelativePositionFromJSON(position), sync.binding!.mapping as never) as number | null;
    } catch {
      return null;
    }
  };
  return threads.flatMap(({ id, anchor }) => {
    const from = absolute(anchor.from);
    const to = absolute(anchor.to);
    // The text was deleted; the thread stays in the panel.
    return from !== null && to !== null && from < to ? [{ id, from, to }] : [];
  });
}

/** Marks commented text without touching the document, so readers can comment too. */
export function CommentHighlights(onOpen: (threadId: string) => void) {
  return Extension.create({
    name: "commentHighlights",
    addProseMirrorPlugins() {
      return [
        new Plugin<CommentState>({
          key: commentKey,
          state: {
            init: () => ({ threads: [], active: null, ranges: [] }),
            apply: (tr, value, _old, state) => {
              const change = tr.getMeta(commentKey) as Partial<CommentState> | undefined;
              if (!change && !tr.docChanged && !tr.getMeta(ySyncPluginKey)) return value;
              const next = { ...value, ...change };
              const size = tr.doc.content.size;
              const ranges = locate(next.threads, ySyncPluginKey.getState(state) as SyncState | undefined).filter((range) => range.to <= size);
              return { ...next, ranges };
            },
          },
          props: {
            decorations: (state) => {
              const value = commentKey.getState(state);
              if (!value?.ranges.length) return null;
              return DecorationSet.create(
                state.doc,
                value.ranges.map(({ id, from, to }) => Decoration.inline(from, to, { class: `commented ${id === value.active ? "active" : ""}`, "data-thread": id })),
              );
            },
            handleClick: (_view, _position, event) => {
              const thread = (event.target as HTMLElement).closest<HTMLElement>("[data-thread]")?.dataset.thread;
              if (thread) onOpen(thread);
              return false;
            },
          },
        }),
      ];
    },
  });
}

export function showThreads(editor: Editor, threads: AnchoredThread[], active: string | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(commentKey, { threads, active }).setMeta("addToHistory", false));
}
