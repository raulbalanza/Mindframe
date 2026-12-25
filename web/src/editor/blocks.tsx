import { useMutation } from "@tanstack/react-query";
import type { NodeViewProps } from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState } from "@tiptap/react";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import katex from "katex";
import { Check, Copy, Download, FileText, Frame, ImagePlus, Maximize2, Pencil, Shapes } from "lucide-react";
import { common, createLowlight } from "lowlight";
import { lazy, Suspense, use, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import * as schema from "../../../shared/editor/schema.ts";
import { COLORS } from "../../../shared/colors.ts";
import { embedUrl, normalizeUrl, safeUrl } from "../../../shared/urls.ts";
import { uploadFile } from "../lib/api.ts";
import { dateText, fileSize, titleOf } from "../lib/format.ts";
import { useMembers } from "../lib/session.tsx";
import { copyText, EmojiPicker, IconButton, PageIcon, Popover, Swatches } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import { pickFile } from "./commands.ts";
import { pastedFiles } from "./files.ts";
import { DrawingContext, useDocScope, useFileUrl, useLinkedPage, usePageHref } from "./context.tsx";

const DatabaseBlockView = lazy(() => import("../database/inline.tsx"));

/** Lets people click into the fields inside a block, and select text there, like in any other field. */
function enterField(event: React.PointerEvent) {
  const field = event.target as HTMLElement;
  if (!field.matches("input, textarea")) return;
  // Chrome does not focus a field that is part of the selection, which it is while its block is selected.
  field.focus({ preventScroll: true });
  // Moving over the text would drag the block instead.
  const block = field.closest<HTMLElement>("[draggable=true]");
  if (!block) return;
  block.draggable = false;
  const stop = () => {
    block.draggable = true;
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
  };
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

const Block = ({ children, ...props }: { children?: ReactNode; className?: string; "data-id"?: string }) => (
  <NodeViewWrapper {...props} contentEditable={false} onPointerDownCapture={enterField}>
    {children}
  </NodeViewWrapper>
);

function SubpageView({ node }: NodeViewProps) {
  const id = node.attrs.pageid as string | null;
  const page = useLinkedPage(id);
  const href = usePageHref();
  if (page === null) return <Block className="block-subpage gone">This page is not available</Block>;
  if (!page) return <Block className="block-subpage">&nbsp;</Block>;
  return (
    <Block className={`block-subpage ${page.trashed ? "gone" : ""}`}>
      <Link to={href(page.id)} draggable={false}>
        <PageIcon page={page} size={18} />
        <span>{titleOf(page)}</span>
        {page.trashed ? <small>in the trash</small> : page.archived && <small>archived</small>}
      </Link>
    </Block>
  );
}

function DatabaseView({ node }: NodeViewProps) {
  return (
    <Block className="block-database">
      <Suspense fallback={<div className="spinner" />}>
        <DatabaseBlockView id={node.attrs.pageid as string | null} />
      </Suspense>
    </Block>
  );
}

function FileView({ node }: NodeViewProps) {
  const { fileid, name, size, mime } = node.attrs as { fileid: string | null; name: string; size: number | null; mime: string };
  const url = useFileUrl();
  if (!fileid) return <Block className="block-file">This file is missing</Block>;
  if (/^video\/(mp4|webm|quicktime)/.test(mime)) return <Block className="block-media"><video controls preload="metadata" src={url(fileid)} /></Block>;
  if (mime.startsWith("audio/")) return <Block className="block-media"><audio controls preload="metadata" src={url(fileid)} /></Block>;
  return (
    <Block className="block-file">
      <a href={url(fileid, mime !== "application/pdf")} target="_blank" rel="noreferrer" draggable={false}>
        <FileText size={18} strokeWidth={1.75} />
        <span>{name || "File"}</span>
        {size && <small>{fileSize(size)}</small>}
        <Download size={16} className="end" />
      </a>
    </Block>
  );
}

function ImageView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const { fileid, url, width, caption } = node.attrs as { fileid: string | null; url: string | null; width: number | null; caption: string };
  const { pageId } = useDocScope();
  const fileUrl = useFileUrl();
  const [address, setAddress] = useState("");
  const upload = useMutation({
    mutationFn: (file: File) => uploadFile(file, pageId),
    onSuccess: ({ id }) => updateAttributes({ fileid: id, url: null }),
  });
  const source = fileid ? fileUrl(fileid) : safeUrl(url);
  if (!source) {
    if (!editor.isEditable) return <Block />;
    return (
      <Block className="block-empty">
        <ImagePlus size={18} strokeWidth={1.75} />
        <button type="button" className="button" disabled={upload.isPending} onClick={() => pickFile("image/*", ([file]) => file && upload.mutate(file))}>
          {upload.isPending ? "Uploading…" : "Choose an image"}
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const target = normalizeUrl(address);
            if (target) updateAttributes({ url: target });
            else toast("That is not a web address.", { bad: true });
          }}
        >
          <input className="input" placeholder="or paste an image address" aria-label="Image address" onPaste={(event) => {
            const [file] = pastedFiles(event.clipboardData);
            if (!file) return;
            event.preventDefault();
            upload.mutate(file);
          }} value={address} onChange={(event) => setAddress(event.target.value)} />
        </form>
      </Block>
    );
  }
  return <Picture source={source} width={width} caption={caption} selected={selected} editable={editor.isEditable} onChange={updateAttributes} />;
}

function CaptionField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  // The page takes a moment to give back what was typed. Waiting for it would send the cursor to the end.
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      className="caption"
      placeholder="Add a caption"
      aria-label="Caption"
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        onChange(event.target.value);
      }}
    />
  );
}

interface PictureProps {
  source: string;
  width: number | null;
  caption: string;
  selected: boolean;
  editable: boolean;
  onChange: (change: { width?: number | null; caption?: string }) => void;
  className?: string;
  alt?: string;
  /** Shown on top of the picture. */
  children?: ReactNode;
}

/** A picture with a caption, which can be made smaller by its sides. */
function Picture({ source, width, caption, selected, editable, onChange, className = "", alt = caption, children }: PictureProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const resize = (event: React.PointerEvent, side: 1 | -1) => {
    event.preventDefault();
    const start = event.clientX;
    const initial = box.current!.offsetWidth;
    const limit = box.current!.parentElement!.offsetWidth;
    let next = initial;
    const move = (e: PointerEvent) => setDraft((next = Math.round(Math.min(limit, Math.max(80, initial + (e.clientX - start) * 2 * side)))));
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      setDraft(null);
      onChange({ width: next >= limit - 4 ? null : next });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };
  return (
    <Block className={`block-image ${className} ${selected ? "selected" : ""}`}>
      <div className="box" ref={box} style={{ width: draft ?? width ?? undefined }}>
        <img src={source} alt={alt} draggable={false} />
        {children}
        {editable && (
          <>
            <span className="resize left" onPointerDown={(event) => resize(event, -1)} />
            <span className="resize right" onPointerDown={(event) => resize(event, 1)} />
          </>
        )}
      </div>
      {editable ? (
        <CaptionField value={caption} onChange={(next) => onChange({ caption: next })} />
      ) : (
        caption && <p className="caption">{caption}</p>
      )}
    </Block>
  );
}

function DrawingView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const { id, fileid, width, caption, text, photos } = node.attrs as { id: string; fileid: string | null; width: number | null; caption: string; text: string; photos: unknown };
  const fileUrl = useFileUrl();
  const open = use(DrawingContext);
  if (!fileid) {
    if (!editor.isEditable || !open) return <Block />;
    return (
      <Block className="block-empty">
        <Shapes size={18} strokeWidth={1.75} />
        <button type="button" className="button" onClick={() => open({ block: id, fileid, edit: true })}>Start drawing</button>
      </Block>
    );
  }
  return (
    <Picture className={`drawing ${photos ? "photos" : ""}`} source={fileUrl(fileid)} width={width} caption={caption} alt={caption || text || "Drawing"} selected={selected} editable={editor.isEditable} onChange={updateAttributes}>
      {open && (
        <span className="picture-tools">
          {editor.isEditable && <button type="button" className="button" onClick={() => open({ block: id, fileid, edit: true })}><Pencil size={14} />Edit drawing</button>}
          <button type="button" className="button" aria-label="View on the whole screen" onClick={() => open({ block: id, fileid, edit: false })}><Maximize2 size={14} /></button>
        </span>
      )}
    </Picture>
  );
}

function EmbedView({ node, updateAttributes, editor }: NodeViewProps) {
  const [address, setAddress] = useState("");
  const source = embedUrl((node.attrs.url as string | null) ?? "");
  if (!source) {
    if (!editor.isEditable) return <Block />;
    return (
      <Block className="block-empty">
        <Frame size={18} strokeWidth={1.75} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const target = normalizeUrl(address);
            if (target && embedUrl(target)) updateAttributes({ url: target });
            else toast("That is not a web address.", { bad: true });
          }}
        >
          <input className="input" autoFocus placeholder="Paste a link from YouTube, Vimeo, Loom, Figma or another site" aria-label="Address to embed" value={address} onChange={(event) => setAddress(event.target.value)} />
          <button className="button">Embed</button>
        </form>
      </Block>
    );
  }
  return (
    <Block className="block-embed">
      <iframe
        src={source}
        title="Embedded content"
        style={{ height: (node.attrs.height as number | null) ?? undefined }}
        loading="lazy"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-presentation"
      />
      <a href={safeUrl(node.attrs.url) ?? undefined} target="_blank" rel="noreferrer">
        {new URL(node.attrs.url as string).hostname}
      </a>
    </Block>
  );
}

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const [open, setOpen] = useState(false);
  const color = COLORS.includes(node.attrs.color) ? (node.attrs.color as string) : "gray";
  const emoji = <button type="button" className="emoji" disabled={!editor.isEditable} aria-label="Change icon and color">{node.attrs.emoji as string}</button>;
  return (
    <NodeViewWrapper className="block-callout" data-wash={color}>
      <div contentEditable={false}>
        {editor.isEditable ? (
          <Popover trigger={emoji} open={open} onOpenChange={setOpen}>
            <Swatches value={color} onChange={(next) => updateAttributes({ color: next ?? "gray" })} />
            <EmojiPicker onPick={(next) => { updateAttributes({ emoji: next }); setOpen(false); }} />
          </Popover>
        ) : (
          emoji
        )}
      </div>
      <NodeViewContent className="content" />
    </NodeViewWrapper>
  );
}

function ContentsView({ editor }: NodeViewProps) {
  const headings = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const found: { text: string; level: number; pos: number }[] = [];
      current?.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading" && node.textContent) found.push({ text: node.textContent, level: node.attrs.level as number, pos });
        return !node.isTextblock;
      });
      return found;
    },
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  return (
    <Block className="block-contents">
      {headings?.length ? (
        headings.map((heading) => (
          <button
            key={heading.pos}
            type="button"
            style={{ paddingLeft: (heading.level - 1) * 18 }}
            onClick={() => (editor.view.nodeDOM(heading.pos) as HTMLElement | null)?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            {heading.text}
          </button>
        ))
      ) : (
        <span>Headings on this page will be listed here.</span>
      )}
    </Block>
  );
}

function MentionView({ node }: NodeViewProps) {
  const { kind, target, label } = node.attrs as { kind: string; target: string; label: string };
  const { shared } = useDocScope();
  const href = usePageHref();
  const page = useLinkedPage(kind === "page" ? target : null);
  const { byId } = useMembers();
  if (kind === "page") {
    return (
      <NodeViewWrapper as="span" className="mention page">
        {page ? (
          <Link to={href(target)} draggable={false}>
            <PageIcon page={page} size={15} />
            <span>{titleOf(page)}</span>
          </Link>
        ) : (
          // On a public page the name of a hidden page stays hidden.
          <span className="gone">{shared || page === null ? "Private page" : label}</span>
        )}
      </NodeViewWrapper>
    );
  }
  const text = kind === "date" ? dateText({ start: target }) : `@${byId.get(target)?.name ?? label}`;
  return (
    <NodeViewWrapper as="span" className={`mention ${kind}`}>
      {text}
    </NodeViewWrapper>
  );
}

const lowlight = createLowlight(common);
const languages = lowlight.listLanguages().sort();
function CodeView({ node, updateAttributes, editor }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  return (
    <NodeViewWrapper className="block-code">
      <div className="bar" contentEditable={false}>
        <select className="input bare" aria-label="Language" disabled={!editor.isEditable} value={(node.attrs.language as string | null) ?? ""} onChange={(event) => updateAttributes({ language: event.target.value || null })}>
          <option value="">Detect language</option>
          {node.attrs.language && !languages.includes(node.attrs.language as string) && <option>{node.attrs.language as string}</option>}
          {languages.map((language) => (
            <option key={language}>{language}</option>
          ))}
        </select>
        <IconButton
          label="Copy code"
          onClick={async () => {
            setCopied(await copyText(node.textContent));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </IconButton>
      </div>
      <pre spellCheck={false}>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

function Formula({ latex, block }: { latex: string; block?: boolean }) {
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (target.current) katex.render(latex, target.current, { displayMode: block, throwOnError: false, trust: false, maxExpand: 200 });
  }, [latex, block]);
  useEffect(() => void import("katex/dist/katex.min.css"), []);
  return <span ref={target} />;
}

function MathView({ node, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const block = node.type.name === "blockMath";
  const latex = (node.attrs.latex as string) ?? "";
  const [open, setOpen] = useState(editor.isEditable && !latex);
  const [draft, setDraft] = useState(latex);
  const close = () => {
    setOpen(false);
    if (draft.trim()) updateAttributes({ latex: draft.trim() });
    else if (!block) deleteNode();
  };
  const formula = latex || draft ? <Formula latex={open ? draft : latex} block={block} /> : <span className="hint">Empty equation</span>;
  return (
    <NodeViewWrapper as={block ? "div" : "span"} className={block ? "block-math" : "inline-math"} contentEditable={false}>
      {editor.isEditable ? (
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (!next) return close();
            setDraft(latex);
            setOpen(true);
          }}
          trigger={<button type="button">{formula}</button>}
        >
          <textarea
            className="input math-input"
            autoFocus
            aria-label="LaTeX"
            placeholder="E = mc^2"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                close();
              }
            }}
          />
          <div className="hint">LaTeX. Press Enter when done.</div>
        </Popover>
      ) : (
        formula
      )}
    </NodeViewWrapper>
  );
}

// Clicks and keys inside these belong to the block, not to the text around it.
const own = { stopEvent: ({ event }: { event: Event }) => !/^(drag|drop)/.test(event.type) };

export const blockViews = [
  schema.Subpage.extend({ addNodeView: () => ReactNodeViewRenderer(SubpageView) }),
  schema.DatabaseBlock.extend({ selectable: false, draggable: false, addNodeView: () => ReactNodeViewRenderer(DatabaseView, { stopEvent: () => true }) }),
  schema.FileBlock.extend({ addNodeView: () => ReactNodeViewRenderer(FileView) }),
  schema.ImageBlock.extend({
    addNodeView: () =>
      ReactNodeViewRenderer(ImageView, { stopEvent: ({ event }) => (event.target as HTMLElement).matches?.("input, button, .resize") && !/^(drag|drop)/.test(event.type) }),
  }),
  schema.Drawing.extend({
    addNodeView: () =>
      ReactNodeViewRenderer(DrawingView, { stopEvent: ({ event }) => !!(event.target as HTMLElement).closest?.("input, button, .resize") && !/^(drag|drop)/.test(event.type) }),
  }),
  schema.Embed.extend({ addNodeView: () => ReactNodeViewRenderer(EmbedView, own) }),
  schema.TableOfContents.extend({ addNodeView: () => ReactNodeViewRenderer(ContentsView, own) }),
  schema.Callout.extend({ addNodeView: () => ReactNodeViewRenderer(CalloutView) }),
  schema.Mention.extend({ addNodeView: () => ReactNodeViewRenderer(MentionView, { as: "span" }) }),
  CodeBlockLowlight.extend({ addNodeView: () => ReactNodeViewRenderer(CodeView) }).configure({ lowlight, enableTabIndentation: true }),
  BlockMath.extend({ addNodeView: () => ReactNodeViewRenderer(MathView, own) }),
  InlineMath.extend({ addNodeView: () => ReactNodeViewRenderer(MathView, { ...own, as: "span" }) }),
];
