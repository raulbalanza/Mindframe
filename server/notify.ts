import { and, inArray, isNull } from "drizzle-orm";
import { canOpen } from "./access.ts";
import { notifications, users, type Db, type NotificationType } from "./db/index.ts";
import type { Events } from "./events.ts";

interface Notice {
  userId: string;
  actorId: string;
  type: NotificationType;
  pageId: string;
  commentId?: string;
  excerpt?: string;
  dedupeKey?: string;
}

/** Notify people about one page. Skips the person who did it and anyone who cannot open the page. */
export async function notify(db: Db, events: Events, notices: Notice[]): Promise<void> {
  const wanted = notices.filter((notice) => notice.userId !== notice.actorId && /^[0-9a-f-]{36}$/i.test(notice.userId));
  const pageId = wanted[0]?.pageId;
  if (!pageId) return;
  const people = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(inArray(users.id, wanted.map((notice) => notice.userId)), isNull(users.deactivatedAt)));
  const allowed = await canOpen(db, pageId, people);
  const values = wanted.filter((notice) => allowed.has(notice.userId));
  if (!values.length) return;
  const created = await db.insert(notifications).values(values).onConflictDoNothing().returning({ userId: notifications.userId });
  for (const userId of new Set(created.map((row) => row.userId))) events.toUser(userId, { type: "notifications" });
}
