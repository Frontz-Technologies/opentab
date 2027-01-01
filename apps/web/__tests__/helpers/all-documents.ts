import { type SearchOptions } from "@/lib/inbox";
import { searchDocuments } from "./inbox-readers";

type Db = Parameters<typeof searchDocuments>[2];

/** Every document of an organisation in the list's order, page by page. */
export async function allDocuments(
  orgId: string,
  db?: Db,
  limit: SearchOptions["limit"] = 200,
) {
  const rows = [];
  // A cursor that comes twice is a loop: fail instead of hanging.
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await searchDocuments(orgId, { limit, cursor }, db);
    if (!page.ok) throw new Error(page.reason);
    rows.push(...page.documents);
    cursor = page.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("a cursor came twice");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return rows;
}
