import { sql } from "drizzle-orm";
import { rows } from "./access.ts";
import type { Db } from "./db/index.ts";

interface Found {
  id: string;
  title: string;
  icon: string | null;
  kind: "page" | "database";
  parentId: string | null;
  parentTitle: string | null;
  /** Marks what was found with the characters 1 and 2. */
  snippet: string | null;
  updatedAt: string;
  archived: boolean;
}

const BATCH = 200;
const BATCHES = 10;

/** Pages with all of the words in their title or text. `reach` says which of them this person or app can open. */
export async function searchPages(db: Db, input: { query: string; limit: number; archived: boolean }, reach: (ids: string[]) => Promise<Map<string, unknown>>) {
  const words = input.query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
  if (!words.length) return [];
  const tsquery = words.map((word) => `${word}:*`).join(" & ");
  const inTitle = sql.join(words.map((word) => sql`p.title ilike ${`%${word}%`}`), sql` and `);
  const results: Omit<Found, "parentId">[] = [];
  // Most of what is found first may be out of reach, so look further until there is enough.
  for (let batch = 0; batch < BATCHES && results.length < input.limit; batch++) {
    const found = await rows<Found>(
      db,
      sql`with q as (select to_tsquery('simple', ${tsquery}) as query)
      select p.id, p.title, p.icon, p.kind, p.updated_at as "updatedAt", p.archived_at is not null as archived, parent.id as "parentId", parent.title as "parentTitle",
        case when c.search @@ q.query then ts_headline('simple', left(c.text, 100000), q.query,
          'StartSel=' || chr(1) || ',StopSel=' || chr(2) || ',MaxFragments=1,MaxWords=18,MinWords=8') end as snippet
      from pages p cross join q
      left join page_content c on c.page_id = p.id
      left join pages parent on parent.id = p.parent_id
      where p.trashed_at is null and not p.is_template and (${input.archived} or p.archived_at is null) and ((${inTitle}) or c.search @@ q.query)
      order by p.archived_at is not null, (case when ${inTitle} then 1 else 0 end) desc,
        (case when p.title ilike ${`${words[0]}%`} then 1 else 0 end) desc,
        coalesce(ts_rank(c.search, q.query), 0) desc, p.updated_at desc, p.id
      limit ${BATCH} offset ${batch * BATCH}`,
    );
    const allowed = await reach([...found.map((page) => page.id), ...found.flatMap((page) => page.parentId ?? [])]);
    for (const { parentId, parentTitle, ...page } of found) {
      if (allowed.has(page.id)) results.push({ ...page, parentTitle: parentId && allowed.has(parentId) ? parentTitle || "Untitled" : null });
    }
    if (found.length < BATCH) break;
  }
  return results.slice(0, input.limit);
}
