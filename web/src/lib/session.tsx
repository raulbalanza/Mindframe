import { useQuery } from "@tanstack/react-query";
import { createContext, use, useMemo, type ReactNode } from "react";
import { api, type Me, type Member } from "./api.ts";

export const SessionContext = createContext<Me | null>(null);

/** The signed-in person. Only for screens behind the sign-in. */
export function useMe(): Me {
  const me = use(SessionContext);
  if (!me) throw new Error("Nobody is signed in");
  return me;
}

/** Whether this workspace lets people keep private pages. An administrator can turn that off. */
export function usePrivateSpace(): boolean {
  const { data } = useQuery(api.auth.status.queryOptions());
  return data?.workspace?.privateSpace ?? true;
}

/** Whether this person can add pages at the top level. Without private pages, guests have no place there. */
export function useCanAddPages(): boolean {
  const { role } = useMe();
  return usePrivateSpace() || role !== "guest";
}

/** The sections that are open to all members, in the order of the sidebar. Guests have none. */
export function useSections() {
  const { data } = useQuery(api.sections.list.queryOptions());
  return data ?? [];
}

/** Where this person can put things at the top level. The first one is where new pages go by themselves. */
export function usePlaces(): { id: string; name: string }[] {
  const sections = useSections();
  return [...(usePrivateSpace() ? [{ id: "private", name: "Private" }] : []), ...sections];
}

export function useMembers() {
  const signedIn = use(SessionContext) !== null;
  const { data } = useQuery({ ...api.members.list.queryOptions(), enabled: signedIn });
  return useMemo(() => {
    const all: Member[] = data ?? [];
    return { all, active: all.filter((member) => !member.deactivated), byId: new Map(all.map((member) => [member.id, member])) };
  }, [data]);
}

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  return <SessionContext value={me}>{children}</SessionContext>;
}
