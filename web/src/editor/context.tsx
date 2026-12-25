import { useQuery } from "@tanstack/react-query";
import { createContext, use } from "react";
import type { Property, Row, View } from "../../../shared/database.ts";
import { api, type TreePage } from "../lib/api.ts";

export interface LinkedPage {
  id: string;
  title: string;
  icon: string | null;
  kind: "page" | "database";
  trashed?: boolean;
  archived?: boolean;
}

export interface PublicDatabase {
  id: string;
  title: string;
  icon: string | null;
  properties: Property[];
  views: View[];
  rows: Row[];
  rowsOpen: boolean;
}

/** What blocks need to know about the page they are on. */
export interface DocScope {
  pageId: string;
  editable: boolean;
  /** Set on a public link, where nobody is signed in. */
  shared?: {
    shareId: string;
    pages: Map<string, LinkedPage>;
    databases: Map<string, PublicDatabase>;
    people: Map<string, string>;
  };
}

export const DocScopeContext = createContext<DocScope>({ pageId: "", editable: false });
export const useDocScope = () => use(DocScopeContext);

export interface DrawingRequest {
  /** The id of the block. */
  block: string;
  fileid: string | null;
  edit: boolean;
}
/** Opens a drawing on the whole screen. Null where that is not possible: on public pages and in old versions. */
export const DrawingContext = createContext<((request: DrawingRequest) => void) | null>(null);

export function useFileUrl() {
  const { shared } = useDocScope();
  return (fileId: string, download = false) => {
    const params = new URLSearchParams();
    if (shared) params.set("share", shared.shareId);
    if (download) params.set("download", "1");
    return `/files/${fileId}${params.size ? `?${params}` : ""}`;
  };
}

export function usePageHref() {
  const { shared } = useDocScope();
  return (pageId: string) => (shared ? `/s/${shared.shareId}/${pageId}` : `/p/${pageId}`);
}

/** Look up a linked page. Null means it is gone or out of reach; undefined means not known yet. */
export function useLinkedPage(id: string | null): LinkedPage | null | undefined {
  const { shared } = useDocScope();
  const tree = useQuery({ ...api.pages.tree.queryOptions(), enabled: !shared && !!id });
  const inTree = tree.data?.find((page: TreePage) => page.id === id);
  const other = useQuery({ ...api.pages.titles.queryOptions({ ids: id ? [id] : [] }), enabled: !shared && !!id && tree.isSuccess && !inTree });
  if (!id) return null;
  if (shared) return shared.pages.get(id) ?? null;
  if (inTree) return inTree;
  if (other.data) return other.data[0] ?? null;
  return undefined;
}
