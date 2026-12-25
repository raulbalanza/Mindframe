import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { toast } from "../ui/toast.tsx";
import { api, client, queryClient, type PageData, type TreePage } from "./api.ts";
import { titleOf } from "./format.ts";

type Change = Partial<Pick<PageData, "title" | "icon" | "cover" | "fullWidth" | "smallText" | "locked">>;

/** Show a change at once; the server's answer follows through the live updates. */
export function patchPage(id: string, change: Change): void {
  void queryClient.cancelQueries({ queryKey: api.pages.get.queryKey({ id }) });
  queryClient.setQueryData(api.pages.get.queryKey({ id }), (page) => page && { ...page, ...change });
  if (change.title !== undefined || change.icon !== undefined) {
    const small = { ...(change.title !== undefined && { title: change.title }), ...(change.icon !== undefined && { icon: change.icon }) };
    queryClient.setQueryData(api.pages.tree.queryKey(), (tree) => tree?.map((page): TreePage => (page.id === id ? { ...page, ...small } : page)));
    queryClient.setQueryData(api.pages.favorites.queryKey(), (list) => list?.map((page) => (page.id === id ? { ...page, ...small } : page)));
  }
}

export function useUpdatePage(id: string) {
  const { mutate } = useMutation(
    api.pages.update.mutationOptions({ onError: () => void queryClient.invalidateQueries({ queryKey: api.pages.get.queryKey({ id }) }) }),
  );
  return (change: Change) => {
    patchPage(id, change);
    mutate({ id, ...change });
  };
}

const refreshTree = () => queryClient.invalidateQueries({ queryKey: api.pages.tree.queryKey() });

export function useCreatePage() {
  const navigate = useNavigate();
  return useMutation(
    api.pages.create.mutationOptions({
      onSuccess: async ({ id }) => {
        await refreshTree();
        navigate(`/p/${id}`);
      },
    }),
  );
}

export function useTrashPage() {
  const navigate = useNavigate();
  const restore = useMutation(api.pages.restore.mutationOptions({ onSuccess: refreshTree }));
  const trash = useMutation(api.pages.trash.mutationOptions({ onSuccess: refreshTree }));
  return (page: { id: string; title: string }, leaveTo?: string) =>
    trash.mutate(
      { id: page.id },
      {
        onSuccess: ({ archived }) => {
          if (leaveTo) navigate(leaveTo);
          const more = archived ? `, with ${archived === 1 ? "1 archived page" : `${archived} archived pages`} inside it` : "";
          toast(`Moved “${titleOf(page)}” to the trash${more}`, { action: { label: "Undo", run: () => restore.mutate({ id: page.id }) } });
        },
      },
    );
}

export function useUnarchivePage() {
  return useMutation(
    api.pages.unarchive.mutationOptions({
      onSuccess: () => Promise.all([refreshTree(), queryClient.invalidateQueries({ queryKey: api.pages.archived.queryKey() })]),
    }),
  );
}

export function useArchivePage() {
  const restore = useUnarchivePage();
  const archive = useMutation(api.pages.archive.mutationOptions({ onSuccess: refreshTree }));
  return (page: { id: string; title: string }) =>
    archive.mutate(
      { id: page.id },
      { onSuccess: () => toast(`Archived “${titleOf(page)}”`, { action: { label: "Undo", run: () => restore.mutate({ id: page.id }) } }) },
    );
}

export function useDuplicatePage() {
  const navigate = useNavigate();
  return useMutation(
    api.pages.duplicate.mutationOptions({
      onSuccess: async ({ id }) => {
        await refreshTree();
        navigate(`/p/${id}`);
      },
    }),
  );
}

export function useSetFavorite() {
  return useMutation(
    api.pages.setFavorite.mutationOptions({
      onMutate: ({ id, favorite }) => queryClient.setQueryData(api.pages.get.queryKey({ id }), (page) => page && { ...page, favorite }),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: api.pages.favorites.queryKey() }),
    }),
  );
}

/** Import files into a page, or to where new pages go when there is none. */
export function useImport() {
  const navigate = useNavigate();
  return (parentId: string | null) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,.txt,.csv";
    input.multiple = true;
    input.onchange = async () => {
      const files = await Promise.all([...(input.files ?? [])].map(async (file) => ({ name: file.name, content: await file.text() })));
      if (!files.length) return;
      try {
        const { ids } = await client.pages.import.mutate({ parentId, files });
        await refreshTree();
        toast(ids.length === 1 ? "Imported 1 page" : `Imported ${ids.length} pages`);
        navigate(`/p/${ids[0]}`);
      } catch (error) {
        toast((error as Error).message, { bad: true });
      }
    };
    input.click();
  };
}
