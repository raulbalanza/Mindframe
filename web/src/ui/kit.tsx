import { Check, ChevronLeft, ChevronRight, Database, FileText } from "lucide-react";
import { AlertDialog, Dialog as RadixDialog, DropdownMenu, Popover as RadixPopover, Tooltip } from "radix-ui";
import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react";
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from "date-fns";
import { COLOR_LABELS, COLORS, colorFor, type Color } from "../../../shared/colors.ts";
import { dayKey } from "../../../shared/database.ts";
import type { Member } from "../lib/api.ts";
import { parseDay } from "../lib/format.ts";

/** The corner of a frame, and a thought in it. The same shape is in `web/public/icon.svg`. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M6.5 28V11.5a5 5 0 0 1 5-5H28" fill="none" stroke="var(--accent)" strokeWidth="4.5" />
      <circle cx="22" cy="22" r="4.5" fill="var(--ochre)" />
    </svg>
  );
}

/** The picture or emoji an administrator chose, or else the logo. */
export function WorkspaceIcon({ workspace, size = 22 }: { workspace: { icon: string | null; iconFileId: string | null } | null | undefined; size?: number }) {
  if (workspace?.iconFileId) return <img className="workspace-icon" width={size} height={size} src={`/files/${workspace.iconFileId}`} alt="" />;
  if (workspace?.icon) return <span className="workspace-icon" style={{ width: size, height: size, fontSize: Math.round(size * 0.82) }}>{workspace.icon}</span>;
  return <Logo size={size} />;
}

export function Hint({ label, keys, children, side = "bottom" }: { label: string; keys?: string; children: ReactNode; side?: "bottom" | "top" | "right" }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" side={side} sideOffset={5} collisionPadding={6}>
          {label}
          {keys && <kbd>{keys}</kbd>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function IconButton({ label, keys, className = "", children, ...props }: { label: string; keys?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Hint label={label} keys={keys}>
      <button type="button" aria-label={label} className={`icon-button ${className}`} {...props}>
        {children}
      </button>
    </Hint>
  );
}

export function PageIcon({ page, size = 16 }: { page: { icon: string | null; kind?: string }; size?: number }) {
  return (
    <span className="page-icon" style={{ fontSize: size - 1 }} aria-hidden>
      {page.icon ?? (page.kind === "database" ? <Database size={size} strokeWidth={1.75} /> : <FileText size={size} strokeWidth={1.75} />)}
    </span>
  );
}

export function Avatar({ person, size = 24 }: { person: Pick<Member, "id" | "name" | "avatarFileId"> & { deactivated?: boolean } | null | undefined; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.44) };
  if (!person) return <span className="avatar" data-color="gray" style={style}>?</span>;
  if (person.avatarFileId) return <img className="avatar" style={style} src={`/files/${person.avatarFileId}`} alt="" />;
  return (
    <span className={`avatar ${person.deactivated ? "away" : ""}`} data-color={colorFor(person.id)} style={style} aria-hidden>
      {[...person.name.trim()][0]?.toUpperCase() ?? "?"}
    </span>
  );
}

// -- Menus ------------------------------------------------------------------

export function Menu({ trigger, children, align = "start", side, onCloseAutoFocus, ...root }: { onCloseAutoFocus?: (event: Event) => void; trigger: ReactNode; children: ReactNode; align?: "start" | "end" | "center"; side?: "top" | "bottom" | "right" } & ComponentProps<typeof DropdownMenu.Root>) {
  return (
    <DropdownMenu.Root modal={false} {...root}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align={align} side={side} onCloseAutoFocus={onCloseAutoFocus} sideOffset={4} collisionPadding={8} onClick={(event) => event.stopPropagation()}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * A menu on something that can also be dragged. An ordinary menu opens when the mouse goes down,
 * which would swallow the drag, so this one waits for a click.
 */
export function GripMenu({ label, className, icon, menu, open: controlled, onOpenChange, ...button }: {
  label: string;
  icon: ReactNode;
  menu: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
} & Omit<ComponentProps<"button">, "children">) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const change = onOpenChange ?? setOwn;
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={change}>
      <button type="button" className={`grip ${className ?? ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} data-state={open ? "open" : "closed"} onClick={() => change(!open)} {...button}>
        {icon}
        <DropdownMenu.Trigger asChild><span className="grip-anchor" aria-hidden tabIndex={-1} /></DropdownMenu.Trigger>
      </button>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="start" sideOffset={4} collisionPadding={8} onClick={(event) => event.stopPropagation()}>
          {menu}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

interface ItemProps {
  icon?: ReactNode;
  children: ReactNode;
  end?: ReactNode;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  keepOpen?: boolean;
  onSelect: () => void;
}
export function MenuItem({ icon, children, end, danger, checked, disabled, keepOpen, onSelect }: ItemProps) {
  return (
    <DropdownMenu.Item
      className={`menu-item ${danger ? "danger" : ""}`}
      disabled={disabled}
      onSelect={(event) => {
        if (keepOpen) event.preventDefault();
        onSelect();
      }}
    >
      {icon}
      <span className="grow">{children}</span>
      {(end || checked) && <span className="end">{checked ? <Check size={15} /> : end}</span>}
    </DropdownMenu.Item>
  );
}
export function SubMenu({ icon, label, end, children }: { icon?: ReactNode; label: string; end?: ReactNode; children: ReactNode }) {
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="menu-item">
        {icon}
        <span className="grow">{label}</span>
        <span className="end">
          {end}
          <ChevronRight size={14} />
        </span>
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent className="menu" sideOffset={4} collisionPadding={8}>
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}
export const MenuLine = () => <DropdownMenu.Separator className="menu-line" />;
export const MenuTitle = ({ children }: { children: ReactNode }) => <DropdownMenu.Label className="menu-title">{children}</DropdownMenu.Label>;

export function Popover({
  trigger,
  children,
  align = "start",
  className = "padded",
  ...root
}: { trigger: ReactNode; children: ReactNode; align?: "start" | "end" | "center"; className?: string } & ComponentProps<typeof RadixPopover.Root>) {
  return (
    <RadixPopover.Root {...root}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content className={`popover ${className}`} align={align} sideOffset={5} collisionPadding={8} onClick={(event) => event.stopPropagation()}>
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
export const PopoverClose = RadixPopover.Close;

// -- Dialogs ----------------------------------------------------------------

export function Dialog({ open, onClose, title, description, className = "", hideTitle, children }: { open: boolean; onClose: () => void; title: string; description?: string; className?: string; hideTitle?: boolean; children: ReactNode }) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="overlay" />
        <RadixDialog.Content className={`dialog ${className}`} {...(description ? {} : { "aria-describedby": undefined })}>
          <RadixDialog.Title className={hideTitle ? "sr-only" : undefined}>{title}</RadixDialog.Title>
          {description && <RadixDialog.Description className="hint">{description}</RadixDialog.Description>}
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Confirm({ open, title, text, action, onConfirm, onClose }: { open: boolean; title: string; text: string; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="dialog">
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description className="hint">{text}</AlertDialog.Description>
          <div className="actions">
            <AlertDialog.Cancel className="button">Cancel</AlertDialog.Cancel>
            <AlertDialog.Action className="button danger" onClick={onConfirm}>
              {action}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

// -- Inputs -----------------------------------------------------------------

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Swatches({ value, onChange, letter }: { value: string | null | undefined; onChange: (color: Color | null) => void; letter?: "ink" | "wash" }) {
  return (
    <div className="swatches">
      <button type="button" className="swatch" title="Default" aria-label="Default" aria-pressed={!value} style={{ boxShadow: value ? "inset 0 0 0 1px var(--line-strong)" : undefined }} onClick={() => onChange(null)}>
        {letter && "A"}
      </button>
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className="swatch"
          title={COLOR_LABELS[color]}
          aria-label={COLOR_LABELS[color]}
          aria-pressed={value === color}
          {...(letter === "ink" ? { "data-ink": color } : { "data-wash": color })}
          onClick={() => onChange(color)}
        >
          {letter && "A"}
        </button>
      ))}
    </div>
  );
}

export function Calendar({ start, end, onPick }: { start?: string | null; end?: string | null; onPick: (day: string) => void }) {
  const [month, setMonth] = useState(() => startOfMonth(start ? parseDay(start) : new Date()));
  const days = eachDayOfInterval({ start: startOfWeek(month, { weekStartsOn: 1 }), end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }) });
  const today = dayKey(new Date());
  return (
    <div className="calendar">
      <header>
        <strong>{format(month, "MMMM yyyy")}</strong>
        <button type="button" className="icon-button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="icon-button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}>
          <ChevronRight size={16} />
        </button>
      </header>
      <div className="days">
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => (
          <span key={day}>{day}</span>
        ))}
        {days.map((date) => {
          const key = dayKey(date);
          const classes = [
            date.getMonth() !== month.getMonth() && "outside",
            key === today && "today",
            start && end && key > start && key < end && "between",
            (key === start || key === end) && "chosen",
          ];
          return (
            <button key={key} type="button" className={classes.filter(Boolean).join(" ")} aria-label={format(date, "MMMM d, yyyy")} aria-pressed={key === start || key === end} onClick={() => onPick(key)}>
              {date.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type EmojiSet = { name: string; emojis: { native: string; name: string; words: string }[] }[];
let emojiData: Promise<EmojiSet> | undefined;
const CATEGORY_NAMES: Record<string, string> = { people: "Smileys and people", nature: "Nature", foods: "Food", activity: "Activities", places: "Places", objects: "Objects", symbols: "Symbols", flags: "Flags" };
function loadEmoji(): Promise<EmojiSet> {
  emojiData ??= import("@emoji-mart/data").then((module) => {
    const data = module.default as unknown as { categories: { id: string; emojis: string[] }[]; emojis: Record<string, { name: string; keywords: string[]; skins: { native: string }[] }> };
    return data.categories.map((category) => ({
      name: CATEGORY_NAMES[category.id] ?? category.id,
      emojis: category.emojis.flatMap((id) => {
        const emoji = data.emojis[id];
        return emoji ? [{ native: emoji.skins[0]!.native, name: emoji.name, words: `${id} ${emoji.name} ${emoji.keywords.join(" ")}`.toLowerCase() }] : [];
      }),
    }));
  });
  return emojiData;
}

export function EmojiPicker({ onPick, onRemove }: { onPick: (emoji: string) => void; onRemove?: () => void }) {
  const [sets, setSets] = useState<EmojiSet>([]);
  const [query, setQuery] = useState("");
  useEffect(() => void loadEmoji().then(setSets), []);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return sets;
    const found = sets.flatMap((set) => set.emojis).filter((emoji) => words.every((word) => emoji.words.includes(word)));
    return [{ name: found.length ? "Results" : "No emoji found", emojis: found.slice(0, 90) }];
  }, [sets, query]);
  return (
    <div className="emoji-picker">
      <div style={{ display: "flex", gap: 6 }}>
        <input className="input" autoFocus placeholder="Search emoji" value={query} onChange={(event) => setQuery(event.target.value)} />
        {onRemove && (
          <button type="button" className="button quiet" style={{ minHeight: 34 }} onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      <div className="grid">
        {shown.map((set) => (
          <section key={set.name}>
            <h4>{set.name}</h4>
            <div className="set">
              {set.emojis.map((emoji) => (
                <button key={emoji.native} type="button" title={emoji.name} aria-label={emoji.name} onClick={() => onPick(emoji.native)}>
                  {emoji.native}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/** Text that is saved when the person leaves the field or presses Enter. */
export function CommitInput({ value, onCommit, className = "input", ...props }: { value: string; onCommit: (value: string) => void } & Omit<ComponentProps<"input">, "value" | "onChange" | "onBlur">) {
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  useEffect(() => setDraft(value), [value]);
  const pending = useRef<() => void>(undefined);
  pending.current = () => draft !== value && onCommit(draft);
  useEffect(() => {
    const commit = () => pending.current?.();
    window.addEventListener("pagehide", commit);
    return () => window.removeEventListener("pagehide", commit);
  }, []);
  return (
    <input
      {...props}
      className={className}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          cancelled.current = true;
          setDraft(value);
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (!cancelled.current && draft !== value) onCommit(draft);
        cancelled.current = false;
      }}
    />
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
