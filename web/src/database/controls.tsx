import { useMutation } from "@tanstack/react-query";
import { ArrowUpDown, Calendar, Eye, EyeOff, Kanban, LayoutGrid, List, ListFilter, MoreHorizontal, Pencil, Plus, Search, Settings2, Table2, Trash2, X, type LucideIcon } from "lucide-react";
import { useState } from "react";
import {
  OPERATOR_LABELS, operatorsFor, RELATIVE_RANGE_LABELS, RELATIVE_RANGES, TITLE_ID, VIEW_TYPES, type FilterOperator, type FilterRule, type Property, type View, type ViewConfig, type ViewType,
} from "../../../shared/database.ts";
import { api, queryClient } from "../lib/api.ts";
import { CommitInput, IconButton, Menu, MenuItem, MenuLine, Popover, SubMenu, Switch } from "../ui/kit.tsx";
import { AddProperty, TypeIcon } from "./properties.tsx";
import { useSource } from "./source.tsx";

export const VIEW_ICONS: Record<ViewType, LucideIcon> = { table: Table2, board: Kanban, list: List, gallery: LayoutGrid, calendar: Calendar };
const VIEW_LABELS: Record<ViewType, string> = { table: "Table", board: "Board", list: "List", gallery: "Gallery", calendar: "Calendar" };

export function ViewTabs({ active, onChoose }: { active: View; onChoose: (id: string) => void }) {
  const source = useSource();
  const settle = { onSettled: () => void queryClient.invalidateQueries({ queryKey: api.databases.get.queryKey({ id: source.id }) }) };
  const add = useMutation(api.databases.addView.mutationOptions(settle));
  const remove = useMutation(api.databases.deleteView.mutationOptions(settle));
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <div className="view-tabs" role="tablist">
      {source.views.map((view) => {
        const Icon = VIEW_ICONS[view.type];
        if (renaming === view.id) {
          return <CommitInput key={view.id} className="input" style={{ width: 140 }} autoFocus aria-label="View name" value={view.name} maxLength={200} onCommit={(name) => name.trim() && source.updateView(view.id, { name })} onBlurCapture={() => setTimeout(() => setRenaming(null))} />;
        }
        const tab = (
          <button key={view.id} type="button" role="tab" aria-selected={view.id === active.id} className="view-tab" onClick={() => onChoose(view.id)}>
            <Icon size={15} strokeWidth={1.75} />
            {view.name}
          </button>
        );
        if (view.id !== active.id || !source.editable) return tab;
        return (
          <span key={view.id} className="view-tab-group">
            {tab}
            <Menu trigger={<button type="button" className="icon-button small" aria-label={`Options for ${view.name}`}><MoreHorizontal size={14} /></button>}>
              <MenuItem icon={<Pencil size={15} />} onSelect={() => setTimeout(() => setRenaming(view.id))}>Rename</MenuItem>
              <SubMenu icon={<Icon size={15} />} label="Show as">
                {VIEW_TYPES.map((type) => { const TypeIcon = VIEW_ICONS[type]; return <MenuItem key={type} icon={<TypeIcon size={15} />} checked={type === view.type} onSelect={() => source.updateView(view.id, { type, config: { ...(type === "board" && !view.config.groupBy && { groupBy: defaultGroup(source.properties) }), ...(type === "calendar" && !view.config.dateBy && { dateBy: defaultDate(source.properties) }) } })}>{VIEW_LABELS[type]}</MenuItem>; })}
              </SubMenu>
              <MenuItem icon={<Plus size={15} />} onSelect={() => add.mutate({ databaseId: source.id, name: `${view.name} (copy)`, type: view.type, config: view.config }, { onSuccess: ({ id }) => onChoose(id) })}>Duplicate</MenuItem>
              <MenuLine />
              <MenuItem danger icon={<Trash2 size={15} />} disabled={source.views.length <= 1} onSelect={() => remove.mutate({ id: view.id })}>Delete view</MenuItem>
            </Menu>
          </span>
        );
      })}
      {source.editable && (
        <Menu trigger={<button type="button" className="icon-button small" aria-label="Add a view"><Plus size={16} /></button>}>
          {VIEW_TYPES.map((type) => { const Icon = VIEW_ICONS[type]; return <MenuItem key={type} icon={<Icon size={15} />} onSelect={() => add.mutate({ databaseId: source.id, name: VIEW_LABELS[type], type }, { onSuccess: ({ id }) => onChoose(id) })}>{VIEW_LABELS[type]}</MenuItem>; })}
        </Menu>
      )}
    </div>
  );
}

export const groupable = (property: Property) => property.type === "status" || property.type === "select";
export const defaultGroup = (properties: Property[]) => (properties.find((p) => p.type === "status") ?? properties.find(groupable))?.id ?? null;
export const defaultDate = (properties: Property[]) => properties.find((p) => p.type === "date")?.id ?? null;

export function ViewControls({ view, query, onQuery }: { view: View; query: string; onQuery: (query: string) => void }) {
  const source = useSource();
  const [searching, setSearching] = useState(false);
  const { config } = view;
  const set = (change: ViewConfig) => source.updateView(view.id, { config: change });
  const filters = config.filters ?? [];
  const sorts = config.sorts ?? [];
  const fields = [{ id: TITLE_ID, name: "Name" }, ...source.properties];
  return (
    <div className="view-controls">
      {searching || query ? (
        <input className="input" style={{ width: 170, minHeight: 28 }} autoFocus placeholder="Find in this view" aria-label="Find in this view" value={query} onChange={(event) => onQuery(event.target.value)} onBlur={() => setSearching(false)} />
      ) : (
        <IconButton label="Find in this view" onClick={() => setSearching(true)}><Search size={16} /></IconButton>
      )}
      {source.editable && (
        <>
          <Popover align="end" trigger={<button type="button" className={`button quiet ${filters.length ? "active" : ""}`}><ListFilter size={15} />Filter{filters.length > 0 && ` ${filters.length}`}</button>}>
            <div className="rules">
              {filters.length > 1 && (
                <label className="match">Show rows that match
                  <select className="input bare" value={config.match ?? "all"} onChange={(event) => set({ match: event.target.value as "all" })}><option value="all">all rules</option><option value="any">any rule</option></select>
                </label>
              )}
              {filters.map((rule, index) => (
                <FilterLine key={index} rule={rule} onChange={(next) => set({ filters: filters.map((entry, at) => (at === index ? next : entry)) })} onRemove={() => set({ filters: filters.filter((_, at) => at !== index) })} />
              ))}
              {!filters.length && <p className="hint">Only show the rows you need.</p>}
              <button type="button" className="button quiet" onClick={() => {
                const property = source.properties[0];
                const id = property?.id ?? TITLE_ID;
                set({ filters: [...filters, { propertyId: id, operator: operatorsFor(property?.type ?? "title")[0]!, value: property?.type === "checkbox" ? true : null }] });
              }}><Plus size={15} />Add a rule</button>
            </div>
          </Popover>
          <Popover align="end" trigger={<button type="button" className={`button quiet ${sorts.length ? "active" : ""}`}><ArrowUpDown size={15} />Sort{sorts.length > 0 && ` ${sorts.length}`}</button>}>
            <div className="rules">
              {sorts.map((sort, index) => (
                <div className="rule" key={index}>
                  <select className="input" aria-label="Sort by" value={sort.propertyId} onChange={(event) => set({ sorts: sorts.map((entry, at) => (at === index ? { ...entry, propertyId: event.target.value } : entry)) })}>
                    {fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}
                  </select>
                  <select className="input" aria-label="Direction" value={sort.direction} onChange={(event) => set({ sorts: sorts.map((entry, at) => (at === index ? { ...entry, direction: event.target.value as "asc" } : entry)) })}><option value="asc">Ascending</option><option value="desc">Descending</option></select>
                  <IconButton label="Remove" className="small" onClick={() => set({ sorts: sorts.filter((_, at) => at !== index) })}><X size={15} /></IconButton>
                </div>
              ))}
              {!sorts.length && <p className="hint">Without a sort, you can drag rows into any order.</p>}
              <button type="button" className="button quiet" onClick={() => set({ sorts: [...sorts, { propertyId: fields.find((field) => !sorts.some((sort) => sort.propertyId === field.id))?.id ?? TITLE_ID, direction: "asc" }] })}><Plus size={15} />Add a sort</button>
            </div>
          </Popover>
          <Popover align="end" trigger={<button type="button" className="icon-button" aria-label="View settings"><Settings2 size={16} /></button>}>
            <ViewSettings view={view} />
          </Popover>
        </>
      )}
    </div>
  );
}

function ViewSettings({ view }: { view: View }) {
  const source = useSource();
  const { config } = view;
  const set = (change: ViewConfig) => source.updateView(view.id, { config: change });
  const hidden = new Set(config.hidden);
  const toggle = (id: string) => set({ hidden: hidden.has(id) ? [...hidden].filter((entry) => entry !== id) : [...hidden, id] });
  return (
    <div className="view-settings">
      {view.type === "board" && (
        <label className="field-row"><span>Group by</span>
          <select className="input" value={config.groupBy ?? ""} onChange={(event) => set({ groupBy: event.target.value || null })}>{source.properties.filter(groupable).map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}</select>
        </label>
      )}
      {view.type === "calendar" && (
        <label className="field-row"><span>Show by</span>
          <select className="input" value={config.dateBy ?? ""} onChange={(event) => set({ dateBy: event.target.value || null })}>{source.properties.filter((property) => property.type === "date").map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}</select>
        </label>
      )}
      {view.type === "table" && <div className="field-row"><span>Wrap long text</span><Switch label="Wrap long text" checked={!!config.wrap} onChange={(wrap) => set({ wrap })} /></div>}
      <div className="menu-title">Properties</div>
      {source.properties.map((property) => (
        <button key={property.id} type="button" className="menu-item" aria-pressed={!hidden.has(property.id)} onClick={() => toggle(property.id)}>
          <TypeIcon type={property.type} />
          <span className="grow" style={{ opacity: hidden.has(property.id) ? 0.55 : 1 }}>{property.name}</span>
          <span className="end">{hidden.has(property.id) ? <EyeOff size={15} /> : <Eye size={15} />}</span>
        </button>
      ))}
      <AddProperty databaseId={source.id} trigger={<button type="button" className="button quiet"><Plus size={15} />Add a property</button>} />
    </div>
  );
}

function FilterLine({ rule, onChange, onRemove }: { rule: FilterRule; onChange: (rule: FilterRule) => void; onRemove: () => void }) {
  const source = useSource();
  const property = source.properties.find((entry) => entry.id === rule.propertyId);
  const type = property?.type ?? "title";
  const operators = operatorsFor(type);
  const pick = (id: string) => {
    const next = source.properties.find((entry) => entry.id === id);
    onChange({ propertyId: id, operator: operatorsFor(next?.type ?? "title")[0]!, value: next?.type === "checkbox" ? true : null });
  };
  const setOperator = (operator: FilterOperator) => {
    const dates = ["date", "created_time", "updated_time"].includes(type);
    const reset = dates && (operator === "within") !== (rule.operator === "within");
    onChange({ ...rule, operator, value: reset ? (operator === "within" ? "past_week" : null) : rule.value });
  };
  const value = () => {
    if (rule.operator === "empty" || rule.operator === "not_empty") return <span className="grow" />;
    const choose = (entries: [string, string][], blank = true) => (
      <select className="input" aria-label="Value" value={String(rule.value ?? "")} onChange={(event) => onChange({ ...rule, value: event.target.value || null })}>
        {blank && <option value="">Choose…</option>}
        {entries.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    );
    switch (type) {
      case "checkbox":
        return choose([["true", "checked"], ["false", "not checked"]], false);
      case "select": case "status": case "multi_select":
        return choose((property!.config.options ?? []).map((option) => [option.id, option.name]));
      case "person": case "created_by": case "updated_by":
        return choose([...source.people.values()].map((person) => [person.id, person.name]));
      case "relation":
        return choose([...source.related.values()].map((page) => [page.id, page.title || "Untitled"]));
      case "date": case "created_time": case "updated_time":
        if (rule.operator === "within") return choose(RELATIVE_RANGES.map((range) => [range, RELATIVE_RANGE_LABELS[range]]), false);
        return <input className="input" type="date" aria-label="Value" value={String(rule.value ?? "")} onChange={(event) => onChange({ ...rule, value: event.target.value || null })} />;
      default:
        return <CommitInput aria-label="Value" placeholder="Value" type={type === "number" ? "number" : "text"} value={String(rule.value ?? "")} onCommit={(next) => onChange({ ...rule, value: next === "" ? null : type === "number" ? Number(next) : next })} />;
    }
  };
  return (
    <div className="rule">
      <select className="input" aria-label="Property" value={rule.propertyId} onChange={(event) => pick(event.target.value)}>
        <option value={TITLE_ID}>Name</option>
        {source.properties.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
      <select className="input" aria-label="Condition" value={rule.operator} onChange={(event) => setOperator(event.target.value as FilterOperator)}>
        {operators.map((operator) => <option key={operator} value={operator}>{OPERATOR_LABELS[operator]}</option>)}
      </select>
      {value()}
      <IconButton label="Remove" className="small" onClick={onRemove}><X size={15} /></IconButton>
    </div>
  );
}

export function NewRowButton({ onAdd }: { onAdd: () => void }) {
  return <button type="button" className="button primary" style={{ minHeight: 28 }} onClick={onAdd}><Plus size={15} />New</button>;
}
