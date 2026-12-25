import { QueryCache, QueryClient, MutationCache } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, httpLink, splitLink, TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { AppRouter } from "../../../server/routers/index.ts";
import { toast } from "../ui/toast.tsx";

export type Outputs = inferRouterOutputs<AppRouter>;
export type PageData = Outputs["pages"]["get"];
export type TreePage = Outputs["pages"]["tree"][number];
export type Member = Outputs["members"]["list"][number];
export type DatabaseData = Outputs["databases"]["get"];
export type Me = NonNullable<Outputs["auth"]["status"]["user"]>;

export const errorCode = (error: unknown) => (error instanceof TRPCClientError ? (error.data?.code as string | undefined) : undefined);
/** An error whose message is meant for people. */
export class ExplainedError extends Error {}
export const errorText = (error: unknown) => {
  if (error instanceof ExplainedError) return error.message;
  if (error instanceof TRPCClientError && error.data) return error.message;
  return "Could not reach the server. Check your connection and try again.";
};

const onError = (error: unknown) => {
  if (errorCode(error) === "UNAUTHORIZED") void queryClient.invalidateQueries({ queryKey: api.auth.status.queryKey() });
};

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      onError(error);
      // Forms show their own errors next to the fields.
      if (!mutation.meta?.quiet) toast(errorText(error), { bad: true });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => count < 2 && !errorCode(error),
    },
  },
});

/**
 * Changes go out at once and may outlive the page, so the last one is not lost when the tab is closed.
 * Batching would hold them back until the next timer, which never comes then.
 */
const sendChange = httpLink({
  url: "/trpc",
  // Browsers only let small requests outlive the page.
  fetch: (url, options) => fetch(url, { ...(options as RequestInit), keepalive: String(options?.body ?? "").length < 30_000 }),
});

export const client = createTRPCClient<AppRouter>({
  links: [splitLink({ condition: (operation) => operation.type === "mutation", true: sendChange, false: httpBatchLink({ url: "/trpc", maxURLLength: 4000 }) })],
});
export const api = createTRPCOptionsProxy<AppRouter>({ client, queryClient });

export async function uploadFile(file: File, pageId?: string): Promise<{ id: string; name: string; mime: string; size: number }> {
  const limit = queryClient.getQueryData(api.auth.status.queryKey())?.maxUploadMb;
  if (limit && file.size > limit * 1024 * 1024) throw new ExplainedError(`Files can be up to ${limit} MB.`);
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`/files${pageId ? `?pageId=${pageId}` : ""}`, { method: "POST", body: form });
  if (!response.ok) {
    const { message } = (await response.json().catch(() => ({}))) as { message?: string };
    throw new ExplainedError(message ?? "The upload did not work. Try again.");
  }
  return response.json();
}

/** Send a backup. Unlike fetch, this can tell how much has been sent. */
export function sendBackup(source: string, file: File, choices: { private: string; section: string }, onProgress: (share: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/import/${source}?${new URLSearchParams({ ...choices, zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}`);
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onerror = () => reject(new ExplainedError("The connection broke off. Try again."));
    request.onload = () => {
      if (request.status < 300) return resolve();
      let message: string | undefined;
      try {
        message = (JSON.parse(request.responseText) as { message?: string }).message;
      } catch {
        // Not from Mindframe, but from something in between.
        if (request.status === 413) message = "A proxy in front of Mindframe does not let files of this size through.";
      }
      reject(new ExplainedError(message ?? "The import did not work. Try again."));
    };
    const form = new FormData();
    form.append("file", file);
    request.send(form);
  });
}

const changing = (databaseId: string) => ["changing", databaseId] as const;

/** Options for a change to a database. Refetching waits for the last of several quick changes, so an old answer never undoes a newer one. */
export const databaseChange = (id: string) => ({
  mutationKey: changing(id),
  onSettled: () => {
    // The change that is settling now still counts as running.
    if (queryClient.isMutating({ mutationKey: changing(id) }) <= 1) void queryClient.invalidateQueries({ queryKey: api.databases.get.queryKey({ id }) });
  },
});

export function refreshDatabase(id: string): void {
  if (!queryClient.isMutating({ mutationKey: changing(id) })) void queryClient.invalidateQueries({ queryKey: api.databases.get.queryKey({ id }) });
}

/** Show a change at once, and drop any answer that is on its way from before it. */
export function patchDatabase(id: string, change: (data: DatabaseData) => DatabaseData): void {
  const queryKey = api.databases.get.queryKey({ id });
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, (data) => data && change(data));
}
