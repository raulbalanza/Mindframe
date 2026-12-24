import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, Plus, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { COLORS } from "../../../shared/colors.ts";
import { formatNumber, isEmpty, type DateValue, type Property, type PropertyValue, type SelectOption } from "../../../shared/database.ts";
import { normalizeUrl, safeUrl } from "../../../shared/urls.ts";
import { api } from "../lib/api.ts";
import { dateText, titleOf } from "../lib/format.ts";
import { Avatar, Calendar, PageIcon, Popover, Switch } from "../ui/kit.tsx";
import { toast } from "../ui/toast.tsx";
import type { Person, Related } from "./source.tsx";

export const OptionTag = ({ option, status }: { option: SelectOption; status?: boolean }) => (
  <span className={`tag ${status ? "status" : ""}`} data-color={option.color} data-group={option.group}>{option.name}</span>
);

export interface CellContext {
  people: Map<string, Person>;
  assignable: Person[];
  related: Map<string, Related>;
  editable: boolean;
}

export function ValueView({ property, value, context }: { property: Property; value: PropertyValue; context: CellContext }): ReactNode {
  if (property.type === "checkbox") return <input type="checkbox" className="check" checked={value === true} readOnly tabIndex={-1} aria-label={property.name} />;
  if (isEmpty(value)) return null;
  const option = (id: string) => property.config.options?.find((entry) => entry.id === id);
  switch (property.type) {
    case "select":
    case "status": {
      const found = option(value as string);
      return found ? <OptionTag option={found} status={property.type === "status"} /> : null;
    }
    case "multi_select":
      return <span className="tags">{(value as string[]).map((id) => { const found = option(id); return found && <OptionTag key={id} option={found} />; })}</span>;
    case "person":
    case "created_by":
    case "updated_by":
      return <span className="tags">{(value as string[]).map((id) => { const person = context.people.get(id); return <span key={id} className="person"><Avatar person={person} size={20} />{person?.name ?? "Former member"}</span>; })}</span>;
    case "relation":
      return <span className="tags">{(value as string[]).map((id) => { const page = context.related.get(id); return page && <span key={id} className="related"><PageIcon page={page} size={14} /><span>{titleOf(page)}</span></span>; })}</span>;
    case "date":
    case "created_time":
    case "updated_time":
      return <span className="date">{dateText(value as DateValue)}</span>;
    case "number":
      return <span className="number">{formatNumber(value as number, property.config.format)}</span>;
    case "url":
    case "email":
    case "phone": {
      const text = String(value);
      const href = property.type === "url" ? normalizeUrl(text) : safeUrl(`${property.type === "email" ? "mailto" : "tel"}:${text.replace(/\s/g, "")}`);
      return href ? <a href={href} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>{text.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a> : text;
    }
    default:
      return <span className="text">{String(value)}</span>;
  }
}

/** Shows a value and opens the right editor for it when clicked. */
export function Cell({ property, value, context, onChange, emptyText, onOption }: {
  property: Property;
  value: PropertyValue;
  context: CellContext;
  onChange: (value: PropertyValue) => void;
  emptyText?: string;
  /** Adds an option to the property and returns its id. */
  onOption?: (name: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const view = <ValueView property={property} value={value} context={context} />;
  const computed = ["created_time", "created_by", "updated_time", "updated_by"].includes(property.type);
  const shown = isEmpty(value) && property.type !== "checkbox" ? <span className="placeholder">{emptyText}</span> : view;
  if (!context.editable || computed) return <div className={`cell ${property.type}`}>{shown}</div>;
  if (property.type === "checkbox") {
    return (
      <label className="cell checkbox">
        <input type="checkbox" className="check" checked={value === true} aria-label={property.name} onChange={(event) => onChange(event.target.checked || null)} />
      </label>
    );
  }
  const close = () => setOpen(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="cell-editor"
      trigger={
        <div className={`cell ${property.type}`} role="button" tabIndex={0} aria-label={`${property.name}: edit`} onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); setOpen(true); } }}>
          {shown}
        </div>
      }
    >
      <ValueEditor property={property} value={value} context={context} onChange={onChange} onClose={close} onOption={onOption} />
    </Popover>
  );
}

function ValueEditor({ property, value, context, onChange, onClose, onOption }: { property: Property; value: PropertyValue; context: CellContext; onChange: (value: PropertyValue) => void; onClose: () => void; onOption?: (name: string) => Promise<string | null> }) {
  switch (property.type) {
    case "select":
    case "status":
    case "multi_select":
      return <OptionEditor property={property} value={value} onChange={onChange} onClose={onClose} onOption={onOption} />;
    case "date":
      return <DateEditor value={value as DateValue | null} onChange={onChange} />;
    case "person":
      return (
        <ListEditor
          items={context.assignable.map((person) => ({ id: person.id, label: person.name, view: <><Avatar person={person} size={20} /><span className="grow">{person.name}</span></> }))}
          value={(value as string[] | null) ?? []}
          onChange={onChange}
          placeholder="Find a person"
        />
      );
    case "relation":
      return <RelationEditor property={property} value={(value as string[] | null) ?? []} onChange={onChange} />;
    default:
      return <TextEditor property={property} value={value} onChange={onChange} onClose={onClose} />;
  }
}

function TextEditor({ property, value, onChange, onClose }: { property: Property; value: PropertyValue; onChange: (value: PropertyValue) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(value === null || value === undefined ? "" : property.type === "number" && property.config.format === "percent" ? String(+((value as number) * 100).toFixed(6)) : String(value));
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const text = draft.trim();
    if (property.type !== "number") {
      if (text !== (value ?? "")) onChange(text || null);
      return;
    }
    if (!text) return onChange(null);
    const parsed = Number(text.replace(/[\s,%$€£]/g, ""));
    if (Number.isNaN(parsed)) return toast(`“${text}” is not a number.`, { bad: true });
    onChange(property.config.format === "percent" ? parsed / 100 : parsed);
  };
  const props = {
    className: "input",
    autoFocus: true,
    "aria-label": property.name,
    value: draft,
    onBlur: commit,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        commit();
        onClose();
      } else if (event.key === "Escape") done.current = true;
    },
  };
  return property.type === "text" ? <textarea rows={Math.min(8, Math.max(2, draft.split("\n").length))} {...props} /> : <input inputMode={property.type === "number" ? "decimal" : undefined} {...props} />;
}

function OptionEditor({ property, value, onChange, onClose, onOption }: { property: Property; value: PropertyValue; onChange: (value: PropertyValue) => void; onClose: () => void; onOption?: (name: string) => Promise<string | null> }) {
  const [query, setQuery] = useState("");
  const many = property.type === "multi_select";
  const chosen = many ? ((value as string[] | null) ?? []) : value ? [value as string] : [];
  const options = property.config.options ?? [];
  const wanted = query.trim().toLowerCase();
  const shown = options.filter((option) => option.name.toLowerCase().includes(wanted));
  const exact = options.some((option) => option.name.toLowerCase() === wanted);
  const pick = (id: string) => {
    if (many) onChange(chosen.includes(id) ? chosen.filter((entry) => entry !== id) : [...chosen, id]);
    else {
      onChange(chosen.includes(id) && property.type !== "status" ? null : id);
      onClose();
    }
    setQuery("");
  };
  const add = async () => {
    const id = await onOption?.(query.trim());
    if (id) pick(id);
  };
  const canAdd = !!onOption && !!wanted && !exact && property.type !== "status";
  return (
    <div className="option-editor">
      <input className="input" autoFocus placeholder={onOption && property.type !== "status" ? "Find or create an option" : "Find an option"} aria-label="Find an option" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (shown[0] && !(canAdd && !shown.length)) pick(shown[0].id);
        else if (canAdd) void add();
      }} />
      {shown.map((option) => (
        <button key={option.id} type="button" className="menu-item" onClick={() => pick(option.id)}>
          <span className="grow"><OptionTag option={option} status={property.type === "status"} /></span>
          {chosen.includes(option.id) && <span className="end"><Check size={15} /></span>}
        </button>
      ))}
      {canAdd && <button type="button" className="menu-item" onClick={add}><Plus size={15} />Create “{query.trim()}”</button>}
      {!shown.length && !canAdd && <p className="hint">No options yet. {onOption && "Type a name to create one."}</p>}
    </div>
  );
}

function DateEditor({ value, onChange }: { value: DateValue | null; onChange: (value: PropertyValue) => void }) {
  const [range, setRange] = useState(Boolean(value?.end));
  const timed = (value?.start.length ?? 0) > 10;
  const day = (stored: string) => { const date = new Date(stored); return stored.length > 10 ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : stored; };
  const clock = (stored: string) => { const date = new Date(stored); return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`; };
  const at = (date: string, time: string) => new Date(`${date}T${time}`).toISOString();
  const start = value ? day(value.start) : null;
  const end = value?.end ? day(value.end) : null;
  const store = (from: string, to: string | null) => onChange(timed ? { start: at(from, clock(value!.start)), end: to && at(to, clock(value!.end ?? value!.start)) } : { start: from, end: to });
  const pick = (picked: string) => {
    if (range && start && !end && picked >= start) store(start, picked);
    else store(picked, null);
  };
  return (
    <div className="date-editor">
      <Calendar key={start?.slice(0, 7)} start={start} end={end} onPick={pick} />
      <div className="menu-line" />
      <div className="menu-item"><span className="grow">End date</span><Switch label="End date" checked={range} onChange={(next) => { setRange(next); if (!next && end) store(start!, null); }} /></div>
      <div className="menu-item"><span className="grow">Time</span>
        {timed && <input type="time" className="input" style={{ width: 110 }} aria-label="Start time" value={clock(value!.start)} onChange={(event) => event.target.value && onChange({ ...value!, start: at(start!, event.target.value) })} />}
        <Switch label="Time" disabled={!value} checked={timed} onChange={(next) => onChange(next ? { start: at(start!, "09:00"), end: end && at(end, "10:00") } : { start: start!, end })} />
      </div>
      {value && <button type="button" className="menu-item" onClick={() => onChange(null)}><X size={15} />Clear</button>}
    </div>
  );
}

function ListEditor({ items, value, onChange, placeholder, empty = "Nothing by that name." }: { items: { id: string; label: string; view: ReactNode }[]; value: string[]; onChange: (value: PropertyValue) => void; placeholder: string; empty?: string }) {
  const [query, setQuery] = useState("");
  const shown = items.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  // What is chosen comes first, so it is easy to remove.
  const [first] = useState(() => new Set(value));
  const sorted = [...shown.filter((item) => first.has(item.id)), ...shown.filter((item) => !first.has(item.id))].slice(0, 100);
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id]);
  return (
    <div className="option-editor">
      <input className="input" autoFocus placeholder={placeholder} aria-label={placeholder} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && sorted[0]) { event.preventDefault(); toggle(sorted[0].id); setQuery(""); } }} />
      {sorted.map((item) => (
        <button key={item.id} type="button" className="menu-item" onClick={() => toggle(item.id)}>
          {item.view}
          {value.includes(item.id) && <span className="end"><Check size={15} /></span>}
        </button>
      ))}
      {!sorted.length && <p className="hint">{empty}</p>}
    </div>
  );
}

function RelationEditor({ property, value, onChange }: { property: Property; value: string[]; onChange: (value: PropertyValue) => void }) {
  const target = property.config.databaseId;
  const { data } = useQuery({ ...api.databases.rowTitles.queryOptions({ id: target! }), enabled: !!target });
  if (!target) return <p className="hint" style={{ padding: 8 }}>Choose which database this property points to from its column menu.</p>;
  if (!data) return <div className="spinner" />;
  return (
    <ListEditor
      items={data.map((page) => ({
        id: page.id,
        label: titleOf(page),
        view: <><PageIcon page={page} /><span className="grow">{titleOf(page)}</span><Link to={`/p/${page.id}`} className="icon-button small" aria-label={`Open ${titleOf(page)}`} onClick={(event) => event.stopPropagation()}><ExternalLink size={13} /></Link></>,
      }))}
      value={value}
      onChange={onChange}
      placeholder="Find a page"
      empty="That database has no rows by this name."
    />
  );
}

/** Lets a cell create the option somebody typed. */
export function useAddOption(property: Property) {
  const update = useMutation(api.databases.updateProperty.mutationOptions());
  return async (name: string): Promise<string | null> => {
    const options = property.config.options ?? [];
    const option: SelectOption = { id: crypto.randomUUID().slice(0, 8), name, color: COLORS[1 + (options.length % (COLORS.length - 1))]! };
    try {
      await update.mutateAsync({ id: property.id, config: { options: [...options, option] } });
      return option.id;
    } catch {
      return null;
    }
  };
}
