import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  Bold, ChevronDown, Code, Columns2, Copy, GripVertical, Italic, Link2, MessageSquare, Palette, Plus, Rows2, Sigma, Strikethrough, Trash2, Underline,
} from "lucide-react";
import { useRef, useState } from "react";
import type { Color } from "../../../shared/colors.ts";
import { normalizeUrl } from "../../../shared/urls.ts";
import { copyText, IconButton, Menu, MenuItem, MenuLine, MenuTitle, Popover, SubMenu, Swatches, GripMenu } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import { modifier } from "../lib/format.ts";
import { BLOCK_KINDS, duplicateBlock, isTextBlock, turnInto, type BlockTarget } from "./commands.ts";

function LinkButton({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const current = (editor.getAttributes("link").href as string | undefined) ?? "";
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" className={`icon-button ${current ? "active" : ""}`} aria-label="Link">
          <Link2 size={16} />
        </button>
      }
    >
      <form
        className="link-form"
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get("href") as string;
          const href = normalizeUrl(value);
          if (value && !href) return toast("That is not a web address.", { bad: true });
          const chain = editor.chain().focus().extendMarkRange("link");
          if (href) chain.setLink({ href }).run();
          else chain.unsetLink().run();
          setOpen(false);
        }}
      >
        <input className="input" name="href" autoFocus defaultValue={current} placeholder="Paste a link" aria-label="Address" />
        <button className="button primary">Save</button>
        {current && (
          <button type="button" className="button" onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); setOpen(false); }}>
            Remove
          </button>
        )}
      </form>
    </Popover>
  );
}

export function Toolbar({ editor, onComment }: { editor: Editor; onComment?: () => void }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      ink: e.getAttributes("ink").color as Color | undefined,
      wash: e.getAttributes("wash").color as Color | undefined,
      kind: BLOCK_KINDS.find((kind) => kind.isActive(e))?.label ?? "Text",
      editable: e.isEditable,
    }),
  });
  const toggle = (name: string) => () => void editor.chain().focus().toggleMark(name).run();
  const paint = (mark: "ink" | "wash") => (color: Color | null) => {
    const chain = editor.chain().focus();
    if (color) chain.setMark(mark, { color }).run();
    else chain.unsetMark(mark).run();
  };
  const marks = [
    ["bold", "Bold", <Bold size={16} />, "B"],
    ["italic", "Italic", <Italic size={16} />, "I"],
    ["underline", "Underline", <Underline size={16} />, "U"],
    ["strike", "Strikethrough", <Strikethrough size={16} />, "Shift S"],
    ["code", "Code", <Code size={16} />, "E"],
  ] as const;
  return (
    <BubbleMenu
      editor={editor}
      className="toolbar"
      options={{ placement: "top-start", offset: 8 }}
      shouldShow={({ state: { selection, doc }, from, to }) =>
        (editor.isEditable || !!onComment) &&
        !(selection instanceof NodeSelection) &&
        !(selection instanceof CellSelection) &&
        !selection.empty &&
        !selection.$from.parent.type.spec.code &&
        doc.textBetween(from, to, " ", " ").trim().length > 0
      }
    >
      {state.editable && (
        <>
          <Menu
            trigger={
              <button type="button" className="button quiet">
                {state.kind}
                <ChevronDown size={14} />
              </button>
            }
          >
            {BLOCK_KINDS.map((kind) => (
              <MenuItem key={kind.id} icon={<kind.icon size={16} strokeWidth={1.75} />} checked={state.kind === kind.label} onSelect={() => setTimeout(() => kind.apply(editor))}>
                {kind.label}
              </MenuItem>
            ))}
          </Menu>
          {marks.map(([name, label, icon, key]) => (
            <IconButton key={name} label={label} keys={modifier + key} className={state[name] ? "active" : ""} aria-pressed={state[name]} onClick={toggle(name)}>
              {icon}
            </IconButton>
          ))}
          <LinkButton editor={editor} />
          <IconButton
            label="Equation"
            onClick={() => {
              const { from, to } = editor.state.selection;
              editor.chain().focus().insertContentAt({ from, to }, { type: "inlineMath", attrs: { latex: editor.state.doc.textBetween(from, to) } }).run();
            }}
          >
            <Sigma size={16} />
          </IconButton>
          <Popover
            trigger={
              <button type="button" className="icon-button" aria-label="Color" data-ink={state.ink}>
                <Palette size={16} />
              </button>
            }
          >
            <div className="colors">
              <span className="label">Text</span>
              <Swatches value={state.ink} letter="ink" onChange={paint("ink")} />
              <span className="label">Highlight</span>
              <Swatches value={state.wash} letter="wash" onChange={paint("wash")} />
            </div>
          </Popover>
        </>
      )}
      {onComment && (
        <button type="button" className="button quiet" onMouseDown={(event) => event.preventDefault()} onClick={onComment}>
          <MessageSquare size={15} />
          Comment
        </button>
      )}
    </BubbleMenu>
  );
}

/** Add and remove rows and columns of the table the cursor is in. */
export function TableTools({ editor }: { editor: Editor }) {
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable && e.isActive("table") });
  if (!active) return null;
  const run = (name: "addRowAfter" | "addRowBefore" | "deleteRow" | "addColumnAfter" | "addColumnBefore" | "deleteColumn" | "toggleHeaderRow" | "toggleHeaderColumn" | "mergeOrSplit" | "deleteTable") => () =>
    void editor.chain().focus()[name]().run();
  return (
    <div className="table-tools" role="toolbar" aria-label="Table">
      <Menu trigger={<button type="button" className="button quiet"><Rows2 size={15} />Row<ChevronDown size={13} /></button>}>
        <MenuItem onSelect={run("addRowBefore")}>Insert above</MenuItem>
        <MenuItem onSelect={run("addRowAfter")}>Insert below</MenuItem>
        <MenuItem onSelect={run("toggleHeaderRow")}>Toggle header row</MenuItem>
        <MenuLine />
        <MenuItem danger onSelect={run("deleteRow")}>Delete row</MenuItem>
      </Menu>
      <Menu trigger={<button type="button" className="button quiet"><Columns2 size={15} />Column<ChevronDown size={13} /></button>}>
        <MenuItem onSelect={run("addColumnBefore")}>Insert left</MenuItem>
        <MenuItem onSelect={run("addColumnAfter")}>Insert right</MenuItem>
        <MenuItem onSelect={run("toggleHeaderColumn")}>Toggle header column</MenuItem>
        <MenuLine />
        <MenuItem danger onSelect={run("deleteColumn")}>Delete column</MenuItem>
      </Menu>
      <button type="button" className="button quiet" onClick={run("mergeOrSplit")}>Merge or split</button>
      <IconButton label="Delete table" onClick={run("deleteTable")}><Trash2 size={15} /></IconButton>
    </div>
  );
}

const COLORABLE = ["paragraph", "heading", "blockquote", "bulletList", "orderedList", "taskList"];

/** The plus and the grip next to the block under the pointer. */
export function BlockHandle({ editor, pageId }: { editor: Editor; pageId: string }) {
  const [target, setTarget] = useState<BlockTarget | null>(null);
  const [open, setOpen] = useState(false);
  // Moving over other blocks on the way to the menu must not change what it acts on.
  const chosen = useRef<BlockTarget | null>(null);
  const change = (next: boolean) => {
    if (next) chosen.current = target;
    setOpen(next);
    editor.commands.setMeta("lockDragHandle", next);
  };
  const act = (run: (block: BlockTarget) => void) => () => {
    const block = chosen.current;
    if (!block) return;
    // Somebody else may have edited above in the meantime.
    const node = editor.state.doc.nodeAt(block.pos);
    if (node?.type === block.node.type) run({ node, pos: block.pos });
  };
  const node = open ? chosen.current?.node : target?.node;
  const paint = (name: "ink" | "wash") => (color: Color | null) =>
    act(({ node: current, pos }) => editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, [name]: color })))();
  return (
    <DragHandle editor={editor} className="block-handle" onNodeChange={({ node: next, pos }) => !open && setTarget(next ? { node: next, pos } : null)}>
      <button
        type="button"
        aria-label="Add a block below"
        title="Add a block below"
        onClick={() => {
          if (!target) return;
          const empty = target.node.type.name === "paragraph" && target.node.content.size === 0;
          const at = target.pos + target.node.nodeSize;
          if (empty) editor.chain().focus().setTextSelection(target.pos + 1).insertContent("/").run();
          else editor.chain().focus().insertContentAt(at, { type: "paragraph" }).setTextSelection(at + 1).insertContent("/").run();
        }}
      >
        <Plus size={16} />
      </button>
      <GripMenu
        open={open}
        onOpenChange={change}
        label="Drag to move, click for options"
        title="Drag to move, click for options"
        icon={<GripVertical size={16} />}
        menu={<>
        {node && isTextBlock(node) && (
          <SubMenu label="Turn into">
            {BLOCK_KINDS.map((kind) => (
              <MenuItem key={kind.id} icon={<kind.icon size={16} strokeWidth={1.75} />} onSelect={() => setTimeout(act((block) => turnInto(editor, block, kind)))}>
                {kind.label}
              </MenuItem>
            ))}
          </SubMenu>
        )}
        {node && COLORABLE.includes(node.type.name) && (
          <SubMenu label="Color">
            <div className="colors" style={{ padding: 8 }}>
              <MenuTitle>Text</MenuTitle>
              <Swatches value={node.attrs.ink as string | null} letter="ink" onChange={paint("ink")} />
              <MenuTitle>Background</MenuTitle>
              <Swatches value={node.attrs.wash as string | null} letter="wash" onChange={paint("wash")} />
            </div>
          </SubMenu>
        )}
        <MenuItem icon={<Copy size={16} strokeWidth={1.75} />} onSelect={act((block) => duplicateBlock(editor, block))}>
          Duplicate
        </MenuItem>
        {node?.attrs.id && (
          <MenuItem icon={<Link2 size={16} strokeWidth={1.75} />} onSelect={act(async (block) => {
            if (await copyText(`${location.origin}/p/${pageId}#${block.node.attrs.id}`)) toast("Link copied");
          })}>
            Copy link to block
          </MenuItem>
        )}
        <MenuLine />
        <MenuItem icon={<Trash2 size={16} strokeWidth={1.75} />} danger onSelect={act(({ node: current, pos }) => void editor.chain().focus().deleteRange({ from: pos, to: pos + current.nodeSize }).run())}>
          Delete
        </MenuItem>
        </>}
      />
    </DragHandle>
  );
}
