import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from "date-fns";
import { Archive, ChevronLeft, ChevronRight, GripVertical, MoreHorizontal, PanelRight, Plus, Trash2 } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  applyView, calculate, CALCULATION_LABELS, CALCULATIONS, dayKey, dayOf, defaultsForView, isEmpty, rawValue, TITLE_ID, valueText,
  type Calculation, type DateValue, type Property, type PropertyValue, type Row, type SelectOption, type View,
} from "../../../shared/database.ts";
import { lastViews } from "../lib/store.ts";
import { titleOf } from "../lib/format.ts";
import { coverStyle } from "../page/page.tsx";
import { CommitInput, GripMenu, IconButton, Menu, MenuItem, PageIcon } from "../ui/kit.tsx";
import { Cell, OptionTag, useAddOption, ValueView } from "./cell.tsx";
import { defaultDate, defaultGroup, groupable, NewRowButton, ViewControls, ViewTabs } from "./controls.tsx";
import { AddProperty, PropertyMenu, TypeIcon } from "./properties.tsx";
import { useSource, type Source } from "./source.tsx";

const PAGE = 100;
let draggedRow: string | null = null;

interface ViewProps {
  view: View;
  rows: Row[];
  shown: Property[];
}

export function DatabaseViews() {
  const source = useSource();
  const saved = lastViews.use()[source.id];
  const view = source.views.find((entry) => entry.id === saved) ?? source.views[0];
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    if (!view) return [];
    const filtered = applyView(source.rows, source.properties, view.config, source.lookups);
    const wanted = query.toLowerCase().trim();
    if (!wanted) return filtered;
    return filtered.filter((row) => [row.title, ...source.properties.map((property) => valueText(property, rawValue(row, property), source.lookups))].some((text) => text.toLowerCase().includes(wanted)));
  }, [source, view, query]);
  if (!view) return null;
  const hidden = new Set(view.config.hidden);
  const props = { view, rows, shown: source.properties.filter((property) => !hidden.has(property.id)) };
  const add = () => source.addRow(defaultsForView(source.properties, view.config), true);
  return (
    <div className="database">
      <div className="database-bar">
        <ViewTabs active={view} onChoose={(id) => lastViews.set((current) => ({ ...current, [source.id]: id }))} />
        <ViewControls view={view} query={query} onQuery={setQuery} />
        {source.editable && <NewRowButton onAdd={add} />}
      </div>
      {view.type === "table" && <TableView {...props} />}
      {view.type === "board" && <BoardView {...props} />}
      {view.type === "list" && <ListView {...props} />}
      {view.type === "gallery" && <GalleryView {...props} />}
      {view.type === "calendar" && <CalendarView {...props} />}
    </div>
  );
}

const context = (source: Source) => source;

function NoRows({ view }: { view: View }) {
  const source = useSource();
  if (source.rows.length > 0) return <p className="no-rows">No rows match{view.config.filters?.length ? " the filters of this view" : ""}.</p>;
  return <p className="no-rows">{source.editable ? "No rows yet. Add the first one below." : "No rows yet."}</p>;
}

/** Opens a row beside the page, or as a page of its own with a modifier key or on public pages. */
function RowLink({ row, className, children }: { row: Row; className?: string; children: ReactNode }) {
  const source = useSource();
  const href = source.rowHref(row.id);
  if (!href) return <span className={className}>{children}</span>;
  return (
    <Link to={href} className={className} draggable={false} onClick={(event) => {
      if (href.startsWith("/s/") || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      source.openRow(row.id);
    }}>{children}</Link>
  );
}

function useLimit(rows: Row[]) {
  const [limit, setLimit] = useState(PAGE);
  const more = rows.length > limit ? <button type="button" className="button quiet" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more of {rows.length}</button> : null;
  return { visible: rows.slice(0, limit), more };
}

// -- Table --------------------------------------------------------------------

function TableView({ view, rows, shown }: ViewProps) {
  const source = useSource();
  const { config } = view;
  const { visible, more } = useLimit(rows);
  const [resizing, setResizing] = useState<Record<string, number>>({});
  const [drop, setDrop] = useState<string | null>(null);
  const width = (id: string) => resizing[id] ?? config.widths?.[id] ?? (id === TITLE_ID ? 280 : 170);
  const columns = [TITLE_ID, ...shown.map((property) => property.id)].map((id) => `${width(id)}px`).join(" ");
  const manual = source.editable && !config.sorts?.length;

  const resize = (id: string) => (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const from = event.clientX;
    const initial = width(id);
    let next = initial;
    const move = (e: PointerEvent) => setResizing({ [id]: (next = Math.min(1200, Math.max(70, initial + e.clientX - from))) });
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      setResizing({});
      if (next !== initial) source.updateView(view.id, { config: { widths: { ...config.widths, [id]: next } } });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };
  const handle = (id: string) => source.editable && <span className="resizer" onPointerDown={resize(id)} />;

  return (
    <div className="table-scroll">
      <div className={`table ${config.wrap ? "wrap" : ""}`} role="table" style={{ "--columns": columns } as React.CSSProperties}>
        <div className="tr head" role="row">
          <div className="th" role="columnheader"><span className="th-label">Name</span>{handle(TITLE_ID)}</div>
          {shown.map((property, index) => {
            const label = <><TypeIcon type={property.type} /><span>{property.name}</span></>;
            return (
              <div className="th" role="columnheader" key={property.id}>
                {source.editable ? (
                  <PropertyMenu
                    property={property}
                    trigger={<button type="button" className="th-label">{label}</button>}
                    neighbours={{ left: index === 0 ? undefined : index === 1 ? null : shown[index - 2]!.id, right: shown[index + 1]?.id }}
                    actions={{
                      sort: (direction) => source.updateView(view.id, { config: { sorts: [{ propertyId: property.id, direction }] } }),
                      hide: () => source.updateView(view.id, { config: { hidden: [...(config.hidden ?? []), property.id] } }),
                    }}
                  />
                ) : <span className="th-label">{label}</span>}
                {handle(property.id)}
              </div>
            );
          })}
          {source.editable && <AddProperty databaseId={source.id} trigger={<button type="button" className="th add" aria-label="Add a property"><Plus size={16} /></button>} />}
        </div>
        {visible.map((row, index) => (
          <div
            key={row.id}
            className="tr"
            role="row"
            data-drop={drop === row.id ? "after" : undefined}
            onDragOver={(event) => {
              if (!draggedRow || !manual || draggedRow === row.id) return;
              event.preventDefault();
              setDrop(row.id);
            }}
            onDragLeave={() => setDrop(null)}
            onDrop={(event) => {
              setDrop(null);
              if (!draggedRow || !manual) return;
              event.preventDefault();
              source.moveRow(draggedRow, row.id);
            }}
          >
            <div className="td name" role="cell">
              {source.editable && (
                <GripMenu
                  className="row-grip"
                  label={`Options for ${titleOf(row)}`}
                  icon={<GripVertical size={14} />}
                  draggable={manual}
                  onDragStart={(event) => { draggedRow = row.id; event.dataTransfer.effectAllowed = "move"; }}
                  onDragEnd={() => (draggedRow = null)}
                  menu={<>
                  <MenuItem icon={<PanelRight size={15} />} onSelect={() => source.openRow(row.id)}>Open</MenuItem>
                  {manual && index > 0 && <MenuItem onSelect={() => source.moveRow(row.id, visible[index - 2]?.id ?? null)}>Move up</MenuItem>}
                  {manual && index < visible.length - 1 && <MenuItem onSelect={() => source.moveRow(row.id, visible[index + 1]!.id)}>Move down</MenuItem>}
                  <MenuItem icon={<Archive size={15} />} onSelect={() => source.archiveRow(row)}>Archive</MenuItem><MenuItem danger icon={<Trash2 size={15} />} onSelect={() => source.trashRow(row)}>Move to trash</MenuItem>
                </>} />
              )}
              {row.icon && <PageIcon page={row} />}
              {source.editable ? (
                <CommitInput className="name-input" aria-label="Name" placeholder="Untitled" value={row.title} maxLength={1000} onCommit={(title) => source.setTitle(row.id, title)} />
              ) : (
                <RowLink row={row} className="name-text">{titleOf(row)}</RowLink>
              )}
              {source.editable && <RowLink row={row} className="open"><PanelRight size={14} />Open</RowLink>}
            </div>
            {shown.map((property) => <div className="td" role="cell" key={property.id}><TableCell property={property} row={row} /></div>)}
          </div>
        ))}
        {!rows.length && <NoRows view={view} />}
        {source.editable && <button type="button" className="add-row" onClick={() => source.addRow(defaultsForView(source.properties, config))}><Plus size={15} />New row</button>}
        {rows.length > 0 && (
          <div className="tr foot" role="row">
            {([TITLE_ID, ...shown] as (typeof TITLE_ID | Property)[]).map((property) => <Total key={property === TITLE_ID ? TITLE_ID : property.id} property={property} view={view} rows={rows} />)}
          </div>
        )}
      </div>
      {more}
    </div>
  );
}

function TableCell({ property, row }: { property: Property; row: Row }) {
  const source = useSource();
  const addOption = useAddOption(property);
  return <Cell property={property} value={rawValue(row, property)} context={context(source)} onChange={(value) => source.setValue(row.id, property.id, value)} onOption={addOption} />;
}

function Total({ property, view, rows }: { property: Property | typeof TITLE_ID; view: View; rows: Row[] }) {
  const source = useSource();
  const id = property === TITLE_ID ? TITLE_ID : property.id;
  const chosen = view.config.calculations?.[id];
  const set = (next: Calculation | null) => {
    const { [id]: _old, ...rest } = view.config.calculations ?? {};
    source.updateView(view.id, { config: { calculations: next ? { ...rest, [id]: next } : rest } });
  };
  const text = chosen ? <><span>{CALCULATION_LABELS[chosen]}</span> <strong>{calculate(rows, property, chosen)}</strong></> : null;
  if (!source.editable) return <div className="total">{text}</div>;
  const usable = property !== TITLE_ID && property.type === "number" ? CALCULATIONS : CALCULATIONS.slice(0, 4);
  return (
    <Menu align="end" trigger={<button type="button" className="total">{text ?? <span className="ghost">Calculate</span>}</button>}>
      <MenuItem checked={!chosen} onSelect={() => set(null)}>None</MenuItem>
      {usable.map((entry) => <MenuItem key={entry} checked={chosen === entry} onSelect={() => set(entry)}>{CALCULATION_LABELS[entry]}</MenuItem>)}
    </Menu>
  );
}

// -- Cards --------------------------------------------------------------------

function CardValues({ row, shown }: { row: Row; shown: Property[] }) {
  const source = useSource();
  const filled = shown.filter((property) => !isEmpty(rawValue(row, property)));
  if (!filled.length) return null;
  return <div className="card-values">{filled.map((property) => <div key={property.id} title={property.name}><ValueView property={property} value={rawValue(row, property)} context={context(source)} />{property.type === "checkbox" && <span>{property.name}</span>}</div>)}</div>;
}

function BoardView({ view, rows, shown }: ViewProps) {
  const source = useSource();
  const [over, setOver] = useState<string | null>(null);
  const groupId = view.config.groupBy ?? defaultGroup(source.properties);
  const property = source.properties.find((entry) => entry.id === groupId && groupable(entry));
  if (!property) return <div className="empty"><strong>Nothing to group by</strong>A board needs a status or select property. {source.editable && <AddProperty databaseId={source.id} trigger={<button type="button" className="button"><Plus size={15} />Add a property</button>} />}</div>;
  const options = property.config.options ?? [];
  const known = new Set(options.map((option) => option.id));
  const loose = rows.filter((row) => !known.has(row.properties[property.id] as string));
  const groups: { id: string | null; option?: SelectOption; rows: Row[] }[] = [
    ...(loose.length || property.type === "select" ? [{ id: null, rows: loose }] : []),
    ...options.map((option) => ({ id: option.id, option, rows: rows.filter((row) => row.properties[property.id] === option.id) })),
  ];
  const others = shown.filter((entry) => entry.id !== property.id);
  const manual = !view.config.sorts?.length;
  const put = (group: string | null, afterId: string | null) => {
    const row = rows.find((entry) => entry.id === draggedRow);
    if (!row) return;
    if ((row.properties[property.id] ?? null) !== group) source.setValue(row.id, property.id, group);
    if (manual && afterId !== row.id) source.moveRow(row.id, afterId);
  };
  return (
    <div className="board">
      {groups.map((group) => {
        const key = group.id ?? "none";
        return (
          <section
            key={key}
            aria-label={group.option?.name ?? `No ${property.name}`}
            className={`column ${over === key ? "over" : ""}`}
            data-tint={group.option?.color}
            onDragOver={(event) => { if (draggedRow && source.editable) { event.preventDefault(); setOver(key); } }}
            onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setOver(null)}
            onDrop={(event) => { event.preventDefault(); setOver(null); put(group.id, group.rows.at(-1)?.id ?? null); }}
          >
            <header>{group.option ? <OptionTag option={group.option} status={property.type === "status"} /> : <span className="hint">No {property.name.toLowerCase()}</span>}<span className="count">{group.rows.length}</span>
              {source.editable && <IconButton label="New row here" className="small" onClick={() => source.addRow({ ...defaultsForView(source.properties, view.config), ...(group.id && { [property.id]: group.id }) }, true)}><Plus size={15} /></IconButton>}
            </header>
            {group.rows.slice(0, 200).map((row) => (
              <div
                key={row.id}
                className="card"
                draggable={source.editable}
                onDragStart={(event) => { draggedRow = row.id; event.dataTransfer.effectAllowed = "move"; }}
                onDragEnd={() => (draggedRow = null)}
                onDrop={(event) => {
                  if (!draggedRow || !source.editable) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setOver(null);
                  const box = event.currentTarget.getBoundingClientRect();
                  const at = group.rows.indexOf(row);
                  put(group.id, event.clientY > box.top + box.height / 2 ? row.id : (group.rows[at - 1]?.id ?? null));
                }}
              >
                <RowLink row={row} className="card-title">{row.icon && <PageIcon page={row} />}<span>{titleOf(row)}</span></RowLink>
                <CardValues row={row} shown={others} />
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function ListView({ view, rows, shown }: ViewProps) {
  const source = useSource();
  const { visible, more } = useLimit(rows);
  return (
    <div className="list-view">
      {visible.map((row) => (
        <div key={row.id} className="list-row">
          <RowLink row={row} className="list-title"><PageIcon page={row} /><span>{titleOf(row)}</span></RowLink>
          <CardValues row={row} shown={shown} />
          {source.editable && <Menu align="end" trigger={<button type="button" className="icon-button small" aria-label={`Options for ${titleOf(row)}`}><MoreHorizontal size={15} /></button>}><MenuItem icon={<Archive size={15} />} onSelect={() => source.archiveRow(row)}>Archive</MenuItem><MenuItem danger icon={<Trash2 size={15} />} onSelect={() => source.trashRow(row)}>Move to trash</MenuItem></Menu>}
        </div>
      ))}
      {!rows.length && <NoRows view={view} />}
      {more}
      {source.editable && <button type="button" className="add-row" onClick={() => source.addRow(defaultsForView(source.properties, view.config), true)}><Plus size={15} />New row</button>}
    </div>
  );
}

function GalleryView({ view, rows, shown }: ViewProps) {
  const source = useSource();
  const { visible, more } = useLimit(rows);
  return (
    <>
      <div className="gallery">
        {visible.map((row) => (
          <RowLink key={row.id} row={row} className="card tile">
            <div className="tile-cover" style={coverStyle(row.cover, source.fileUrl) ?? undefined}>{!row.cover && row.icon}</div>
            <div className="card-title">{row.cover && row.icon && <PageIcon page={row} />}<span>{titleOf(row)}</span></div>
            <CardValues row={row} shown={shown.filter((property) => !["url", "email", "phone"].includes(property.type))} />
          </RowLink>
        ))}
        {source.editable && <button type="button" className="tile new" onClick={() => source.addRow(defaultsForView(source.properties, view.config), true)}><Plus size={16} />New</button>}
      </div>
      {!rows.length && !source.editable && <NoRows view={view} />}
      {more}
    </>
  );
}

// -- Calendar -------------------------------------------------------------------

function CalendarView({ view, rows, shown }: ViewProps) {
  const source = useSource();
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [over, setOver] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const dateId = view.config.dateBy ?? defaultDate(source.properties);
  const property = source.properties.find((entry) => entry.id === dateId && entry.type === "date");
  if (!property) return <div className="empty"><strong>No dates to show</strong>A calendar needs a date property. {source.editable && <AddProperty databaseId={source.id} trigger={<button type="button" className="button"><Plus size={15} />Add a property</button>} />}</div>;
  const days = eachDayOfInterval({ start: startOfWeek(month, { weekStartsOn: 1 }), end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }) });
  const today = dayKey(new Date());
  const dated = rows.flatMap((row) => {
    const value = row.properties[property.id] as DateValue | null | undefined;
    return value ? [{ row, value, start: dayOf(value.start), end: dayOf(value.end ?? value.start) }] : [];
  });
  const undated = rows.length - dated.length;
  const status = shown.find((entry) => entry.type === "status");
  /** Keep the length and the time of day when an entry moves to another day. */
  const reschedule = (day: string) => {
    const entry = dated.find(({ row }) => row.id === draggedRow);
    if (!entry) return;
    const shift = Math.round((Date.parse(day) - Date.parse(entry.start)) / 86_400_000);
    const moved = (stored: string) => {
      if (stored.length === 10) return new Date(Date.parse(stored) + shift * 86_400_000).toISOString().slice(0, 10);
      const date = new Date(stored);
      date.setDate(date.getDate() + shift);
      return date.toISOString();
    };
    if (shift) source.setValue(entry.row.id, property.id, { start: moved(entry.value.start), end: entry.value.end ? moved(entry.value.end) : null } as PropertyValue);
  };
  return (
    <div className="calendar-view">
      <header>
        <strong>{format(month, "MMMM yyyy")}</strong>
        {undated > 0 && <span className="hint">{undated} without a date</span>}
        <button type="button" className="button quiet" onClick={() => setMonth(startOfMonth(new Date()))}>Today</button>
        <IconButton label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={16} /></IconButton>
        <IconButton label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={16} /></IconButton>
      </header>
      <div className="month" ref={grid}>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => <span key={day} className="weekday">{day}</span>)}
        {days.map((date) => {
          const day = dayKey(date);
          const entries = dated.filter(({ start, end }) => start <= day && day <= end);
          return (
            <div key={day} className={`day ${date.getMonth() !== month.getMonth() ? "outside" : ""} ${day === today ? "today" : ""} ${over === day ? "over" : ""}`} aria-label={format(date, "MMMM d")}
              onDragOver={(event) => { if (draggedRow && source.editable) { event.preventDefault(); setOver(day); } }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => { event.preventDefault(); setOver(null); reschedule(day); }}
            >
              <span className="date-number">{date.getDate()}</span>
              {source.editable && <button type="button" className="icon-button small" aria-label={`New row on ${format(date, "MMMM d")}`} onClick={() => source.addRow({ ...defaultsForView(source.properties, view.config), [property.id]: { start: day } }, true)}><Plus size={14} /></button>}
              {entries.map(({ row, start }) => {
                const option = status?.config.options?.find((entry) => entry.id === row.properties[status.id]);
                return (
                  <div key={row.id} className={`entry ${start < day ? "continued" : ""}`} data-color={option?.color ?? "gray"} draggable={source.editable} onDragStart={(event) => { draggedRow = row.id; event.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => (draggedRow = null)}>
                    <RowLink row={row}>{row.icon} {titleOf(row)}</RowLink>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
