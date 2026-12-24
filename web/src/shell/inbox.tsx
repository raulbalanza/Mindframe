import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, queryClient, type Outputs } from "../lib/api.ts";
import { timeAgo, titleOf } from "../lib/format.ts";
import { useMembers } from "../lib/session.tsx";
import { Avatar } from "../ui/kit.tsx";

type Notice = Outputs["notifications"]["list"][number];
const TEXT: Record<Notice["type"], string> = {
  mention: "mentioned you in",
  comment: "commented on",
  reply: "replied in",
  share: "shared a page with you:",
  assigned: "assigned you to",
};

export function InboxPanel({ onOpen }: { onOpen: () => void }) {
  const { data: notices } = useQuery({ ...api.notifications.list.queryOptions(), staleTime: 0 });
  const { byId } = useMembers();
  const navigate = useNavigate();
  const read = useMutation(
    api.notifications.markRead.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: api.notifications.list.queryKey() });
        void queryClient.invalidateQueries({ queryKey: api.notifications.unread.queryKey() });
      },
    }),
  );
  return (
    <>
      <header>
        <strong>Inbox</strong>
        {notices?.some((notice) => !notice.readAt) && <button type="button" className="button quiet" onClick={() => read.mutate({})}>Mark all as read</button>}
      </header>
      {notices?.length === 0 && (
        <div className="empty">
          <strong>Nothing new</strong>
          Mentions, replies and pages shared with you show up here.
        </div>
      )}
      {notices?.map((notice) => (
        <button key={notice.id} type="button" className="notice" onClick={() => {
          if (!notice.readAt) read.mutate({ ids: [notice.id] });
          navigate(`/p/${notice.pageId}${notice.commentId ? "?thread=" + notice.commentId : ""}`);
          onOpen();
        }}>
          <Avatar person={byId.get(notice.actorId ?? "")} size={28} />
          <div>
            <p><strong>{byId.get(notice.actorId ?? "")?.name ?? "Somebody"}</strong> {TEXT[notice.type]} <strong>{titleOf(notice.page)}</strong></p>
            {notice.excerpt && <p className="excerpt">{notice.type === "assigned" ? `As ${notice.excerpt}` : notice.excerpt}</p>}
            <time>{timeAgo(notice.createdAt)}</time>
          </div>
          {!notice.readAt && <i aria-label="Unread" />}
        </button>
      ))}
    </>
  );
}
