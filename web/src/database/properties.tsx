import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowDownAZ, ArrowLeft, ArrowRight, ArrowUpAZ, AtSign, CalendarDays, CircleDot, Clock, EyeOff, Hash, Link2, ListChecks, Phone, Plus, SquareCheck, Tags, Trash2, Type, User, Waypoints, X, type LucideIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { COLORS } from "../../../shared/colors.ts";
import {
  NUMBER_FORMATS, PROPERTY_TYPE_LABELS, PROPERTY_TYPES, rawValue, STATUS_GROUPS, type Property, type PropertyConfig, type PropertyType, type PropertyValue, type Row, type SelectOption,
} from "../../../shared/database.ts";
import { api, databaseChange, queryClient, type PageData } from "../lib/api.ts";
import { titleOf } from "../lib/format.ts";
import { CommitInput, Confirm, Popover, PopoverClose, Swatches } from "../ui/kit.tsx";
import { Cell, useAddOption, type CellContext } from "./cell.tsx";
import { useLookups, type Related } from "./source.tsx";

export const TYPE_ICONS: Record<PropertyType, LucideIcon> = {
  text: Type, number: Hash, select: CircleDot, multi_select: Tags, status: ListChecks, date: CalendarDays, person: User, checkbox: SquareCheck, url: Link2, email: AtSign, phone: Phone, relation: Waypoints,
  created_time: Clock, created_by: User, updated_time: Clock, updated_by: User,
};
export function TypeIcon({ type, size = 15 }: { type: PropertyType; size?: number }) {
  const Icon = TYPE_ICONS[type];
  return <Icon size={size} strokeWidth={1.75} />;
}

const FORMAT_LABELS: Record<(typeof NUMBER_FORMATS)[number], string> = { plain: "1234.5", comma: "1,234.5", percent: "Percent", dollar: "US dollar", euro: "Euro", pound: "Pound" };
const GROUP_LABELS = { todo: "To do", active: "In progress", done: "Done" } as const;

export function AddProperty({ databaseId, trigger }: { databaseId: string; trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  const add = useMutation(api.databases.addProperty.mutationOptions({ onSettled: () => void queryClient.invalidateQueries({ queryKey: api.databases.get.queryKey({ id: databaseId }) }) }));
  const { data: page } = useQuery({ ...api.databases.get.queryOptions({ id: databaseId }), enabled: open });
  const freeName = (type: PropertyType) => {
    const taken = new Set(page?.properties.map((property) => property.name));
    let name = PROPERTY_TYPE_LABELS[type];
    for (let n = 2; taken.has(name); n++) name = `${PROPERTY_TYPE_LABELS[type]} ${n}`;
    return name;
  };
  return (
    <Popover open={open} onOpenChange={setOpen} className="menu" trigger={trigger}>
      <div className="menu-title">New property</div>
      {PROPERTY_TYPES.map((type) => (
        <button key={type} type="button" className="menu-item" onClick={() => { add.mutate({ databaseId, name: freeName(type), type }); setOpen(false); }}>
          <TypeIcon type={type} size={16} />
          {PROPERTY_TYPE_LABELS[type]}
        </button>
      ))}
    </Popover>
  );
}

/** Everything about one property: name, type, options, and where it stands. */
export function PropertyMenu({ property, trigger, actions, neighbours }: {
  property: Property;
  trigger: ReactNode;
  actions?: { sort: (direction: "asc" | "desc") => void; hide: () => void };
  neighbours?: { left: string | null | undefined; right: string | undefined };
}) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const update = useMutation(api.databases.updateProperty.mutationOptions());
  const remove = useMutation(api.databases.deleteProperty.mutationOptions());
  const move = useMutation(api.databases.moveProperty.mutationOptions());
  const setConfig = (config: PropertyConfig) => update.mutate({ id: property.id, config });
  const databases = useQuery({ ...api.databases.list.queryOptions(), enabled: open && property.type === "relation" });
  const action = (icon: ReactNode, label: string, run: () => void, danger = false) => (
    <PopoverClose asChild><button type="button" className={`menu-item ${danger ? "danger" : ""}`} onClick={run}>{icon}{label}</button></PopoverClose>
  );
  return (
    <>
      <Popover open={open} onOpenChange={setOpen} className="menu property-menu" trigger={trigger}>
        <div className="property-form">
          <CommitInput aria-label="Property name" value={property.name} maxLength={200} onCommit={(name) => name.trim() && update.mutate({ id: property.id, name })} />
          <label className="field-row"><span>Type</span>
            <select className="input" value={property.type} onChange={(event) => update.mutate({ id: property.id, type: event.target.value as PropertyType })}>
              {PROPERTY_TYPES.map((type) => <option key={type} value={type}>{PROPERTY_TYPE_LABELS[type]}</option>)}
            </select>
          </label>
          {property.type === "number" && (
            <label className="field-row"><span>Format</span>
              <select className="input" value={property.config.format ?? "plain"} onChange={(event) => setConfig({ format: event.target.value as (typeof NUMBER_FORMATS)[number] })}>
                {NUMBER_FORMATS.map((format) => <option key={format} value={format}>{FORMAT_LABELS[format]}</option>)}
              </select>
            </label>
          )}
          {property.type === "relation" && (
            <label className="field-row"><span>Points to</span>
              <select className="input" value={property.config.databaseId ?? ""} onChange={(event) => setConfig({ databaseId: event.target.value || null })}>
                <option value="">Choose a database</option>
                {databases.data?.map((database) => <option key={database.id} value={database.id}>{titleOf(database)}</option>)}
              </select>
            </label>
          )}
          {["select", "multi_select", "status"].includes(property.type) && <Options property={property} onChange={(options) => setConfig({ options })} />}
        </div>
        <div className="menu-line" />
        {actions && action(<ArrowUpAZ size={16} />, "Sort ascending", () => actions.sort("asc"))}
        {actions && action(<ArrowDownAZ size={16} />, "Sort descending", () => actions.sort("desc"))}
        {neighbours && neighbours.left !== undefined && action(<ArrowLeft size={16} />, "Move left", () => move.mutate({ id: property.id, afterId: neighbours.left! }))}
        {neighbours?.right && action(<ArrowRight size={16} />, "Move right", () => move.mutate({ id: property.id, afterId: neighbours.right! }))}
        {actions && action(<EyeOff size={16} />, "Hide in this view", actions.hide)}
        {action(<Trash2 size={16} />, "Delete property", () => setRemoving(true), true)}
      </Popover>
      <Confirm open={removing} title={`Delete “${property.name}”?`} text="Its values are removed from every row. This cannot be undone." action="Delete property" onClose={() => setRemoving(false)} onConfirm={() => remove.mutate({ id: property.id })} />
    </>
  );
}

function Options({ property, onChange }: { property: Property; onChange: (options: SelectOption[]) => void }) {
  const options = property.config.options ?? [];
  const status = property.type === "status";
  const change = (id: string, next: Partial<SelectOption>) => onChange(options.map((option) => (option.id === id ? { ...option, ...next } : option)));
  const add = (group?: SelectOption["group"]) => onChange([...options, { id: crypto.randomUUID().slice(0, 8), name: "New option", color: COLORS[1 + (options.length % (COLORS.length - 1))]!, ...(group && { group }) }]);
  const line = (option: SelectOption) => (
    <div className="option-line" key={option.id}>
      <Popover trigger={<button type="button" className="dot" data-wash={option.color} aria-label={`Color of ${option.name}`} />}>
        <Swatches value={option.color} onChange={(color) => change(option.id, { color: color ?? "gray" })} />
      </Popover>
      <CommitInput className="input" aria-label="Option name" value={option.name} maxLength={200} onCommit={(name) => name.trim() && change(option.id, { name: name.trim() })} />
      <button type="button" className="icon-button small" aria-label={`Delete ${option.name}`} disabled={status && options.length <= 1} onClick={() => onChange(options.filter((entry) => entry.id !== option.id))}><X size={14} /></button>
    </div>
  );
  if (status) {
    return <>{STATUS_GROUPS.map((group) => (
      <div key={group} className="options">
        <div className="options-head">{GROUP_LABELS[group]}<button type="button" className="icon-button small" aria-label={`Add to ${GROUP_LABELS[group]}`} onClick={() => add(group)}><Plus size={14} /></button></div>
        {options.filter((option) => (option.group ?? "todo") === group).map(line)}
      </div>
    ))}</>;
  }
  return (
    <div className="options">
      <div className="options-head">Options<button type="button" className="icon-button small" aria-label="Add an option" onClick={() => add()}><Plus size={14} /></button></div>
      {options.map(line)}
    </div>
  );
}

/** The values of a row, shown above its text. */
export function RowProperties({ page, editable }: { page: PageData; editable: boolean }) {
  const { databaseId, properties } = page.row!;
  const { data: database } = useQuery(api.databases.get.queryOptions({ id: databaseId }));
  const related = useMemo(() => new Map<string, Related>((database?.related ?? []).map((entry) => [entry.id, entry])), [database]);
  const { people, assignable } = useLookups(related);
  const context = { people, assignable, related, editable };
  const row = { ...page, position: "" } as unknown as Row;
  const setValue = useMutation({ ...api.databases.setValue.mutationOptions(), ...databaseChange(databaseId) });
  const change = (property: Property, value: PropertyValue) => {
    queryClient.setQueryData(api.pages.get.queryKey({ id: page.id }), (current) => current && { ...current, properties: { ...current.properties, [property.id]: value } });
    setValue.mutate({ rowId: page.id, propertyId: property.id, value });
  };
  return (
    <div className="row-properties">
      {(properties as Property[]).map((property) => (
        <div className="row-property" key={property.id}>
          {editable ? (
            <PropertyMenu property={property} trigger={<button type="button" className="name"><TypeIcon type={property.type} /><span>{property.name}</span></button>} />
          ) : (
            <span className="name"><TypeIcon type={property.type} /><span>{property.name}</span></span>
          )}
          <RowCell property={property} value={rawValue(row, property)} context={context} onChange={(value) => change(property, value)} />
        </div>
      ))}
      {editable && <div><AddProperty databaseId={databaseId} trigger={<button type="button" className="button quiet"><Plus size={15} />Add a property</button>} /></div>}
    </div>
  );
}

function RowCell(props: { property: Property; value: PropertyValue; context: CellContext; onChange: (value: PropertyValue) => void }) {
  const addOption = useAddOption(props.property);
  return <Cell {...props} emptyText="Empty" onOption={addOption} />;
}
