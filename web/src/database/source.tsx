import { useMutation, useQuery } from "@tanstack/react-query";
import { createContext, use, useMemo } from "react";
import { useSearchParams } from "react-router";
import { atLeast } from "../../../shared/access.ts";
import type { Lookups, Property, PropertyValue, Row, View, ViewConfig } from "../../../shared/database.ts";
import { useDocScope } from "../editor/context.tsx";
import { useArchivePage } from "../lib/actions.ts";
import { api, databaseChange, patchDatabase, type Member } from "../lib/api.ts";
import { useMembers } from "../lib/session.tsx";

export type Person = Pick<Member, "id" | "name" | "avatarFileId"> & { deactivated?: boolean };
export interface Related {
  id: string;
  title: string;
  icon: string | null;
}

/** One database as the views see it, whether it is live or on a public page. */
export interface Source {
  id: string;
  title: string;
  icon: string | null;
  properties: Property[];
  views: View[];
  rows: Row[];
  editable: boolean;
  lookups: Lookups;
  people: Map<string, Person>;
  assignable: Person[];
  related: Map<string, Related>;
  fileUrl: (id: string) => string;
  rowHref: (id: string) => string | null;
  openRow: (id: string) => void;
  setValue: (rowId: string, propertyId: string, value: PropertyValue) => void;
  addRow: (values?: Record<string, PropertyValue>, open?: boolean) => void;
  setTitle: (rowId: string, title: string) => void;
  moveRow: (rowId: string, afterId: string | null) => void;
  trashRow: (row: Row) => void;
  archiveRow: (row: Row) => void;
  updateView: (viewId: string, change: { name?: string; type?: View["type"]; config?: ViewConfig }) => void;
}

export const SourceContext = createContext<Source | null>(null);
export function useSource(): Source {
  const source = use(SourceContext);
  if (!source) throw new Error("Not inside a database");
  return source;
}

const nothing = () => {};

export function useLookups(related: Map<string, Related>) {
  const { byId, active } = useMembers();
  const { shared } = useDocScope();
  return useMemo(() => {
    const people = new Map<string, Person>(shared ? [...shared.people].map(([id, name]) => [id, { id, name, avatarFileId: null }]) : byId);
    const lookups: Lookups = { userName: (id) => people.get(id)?.name ?? "", pageTitle: (id) => related.get(id)?.title || (related.has(id) ? "Untitled" : "") };
    return { people, assignable: active as Person[], lookups };
  }, [byId, active, shared, related]);
}

export function useDatabaseSource(id: string | null): { source: Source | null; error: unknown } {
  const { shared } = useDocScope();
  const [, setParams] = useSearchParams();
  const query = useQuery({ ...api.databases.get.queryOptions({ id: id! }), enabled: !!id && !shared });
  const published = id ? shared?.databases.get(id) : undefined;
  const data = shared ? undefined : query.data;
  const related = useMemo(() => new Map((data?.related ?? []).map((page) => [page.id, page])), [data]);
  const found = useLookups(related);

  const change = databaseChange(id ?? "");
  const setValue = useMutation({ ...api.databases.setValue.mutationOptions(), ...change });
  const create = useMutation({ ...api.pages.create.mutationOptions(), ...change });
  const update = useMutation({ ...api.pages.update.mutationOptions(), ...change });
  const move = useMutation({ ...api.pages.move.mutationOptions(), ...change });
  const trash = useMutation({ ...api.pages.trash.mutationOptions(), ...change });
  const archive = useArchivePage();
  const view = useMutation({ ...api.databases.updateView.mutationOptions(), ...change, scope: { id: `views:${id}` } });

  const source = useMemo<Source | null>(() => {
    if (!id) return null;
    if (published) {
      return {
        ...published,
        ...found,
        editable: false,
        assignable: [],
        related,
        fileUrl: (file) => `/files/${file}?share=${shared!.shareId}`,
        rowHref: (row) => (published.rowsOpen ? `/s/${shared!.shareId}/${row}` : null),
        openRow: nothing, setValue: nothing, addRow: nothing, setTitle: nothing, moveRow: nothing, trashRow: nothing, archiveRow: nothing, updateView: nothing,
      };
    }
    if (!data) return null;
    const openRow = (row: string) => setParams((params) => { params.set("peek", row); return params; });
    const editRow = (rowId: string, change: (row: Row) => Row) => patchDatabase(id, (current) => ({ ...current, rows: current.rows.map((row) => (row.id === rowId ? change(row) : row)) }));
    return {
      ...(data as unknown as Pick<Source, "id" | "title" | "icon" | "properties" | "views" | "rows">),
      ...found,
      related,
      editable: atLeast(data.level, "edit") && !data.locked,
      fileUrl: (file) => `/files/${file}`,
      rowHref: (row) => `/p/${row}`,
      openRow,
      setValue: (rowId, propertyId, value) => {
        editRow(rowId, (row) => ({ ...row, properties: { ...row.properties, [propertyId]: value } }));
        setValue.mutate({ rowId, propertyId, value });
      },
      addRow: (values, open) => create.mutate({ parentId: id, properties: values }, { onSuccess: ({ id: row }) => open && openRow(row) }),
      setTitle: (rowId, title) => {
        editRow(rowId, (row) => ({ ...row, title }));
        update.mutate({ id: rowId, title });
      },
      moveRow: (rowId, afterId) => move.mutate({ id: rowId, parentId: id, afterId }),
      trashRow: (row) => {
        patchDatabase(id, (current) => ({ ...current, rows: current.rows.filter((entry) => entry.id !== row.id) }));
        trash.mutate({ id: row.id });
      },
      archiveRow: archive,
      updateView: (viewId, next) => {
        patchDatabase(id, (current) => ({
          ...current,
          views: current.views.map((entry) => (entry.id === viewId ? { ...entry, ...next, config: { ...entry.config, ...next.config } } : entry)),
        }));
        view.mutate({ id: viewId, ...next });
      },
    };
  }, [id, data, published, found, related]);
  return { source, error: query.error };
}
