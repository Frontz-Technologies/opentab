import { sql } from "drizzle-orm";
import type { createDb } from "@opentab/db";

type Conn = Pick<ReturnType<typeof createDb>, "execute">;

/** The server process of this connection; ask inside the transaction that holds the lock. */
export async function backendPid(conn: Conn): Promise<number> {
  const rows = await conn.execute<{ pid: number }>(
    sql`select pg_backend_pid() as pid`,
  );
  return (rows as unknown as { pid: number }[])[0].pid;
}

/**
 * Sessions waiting on `holderPid`'s locks, directly or behind another waiter. Counting all
 * sessions would include other test files on the shared server.
 */
export async function waitingBehind(
  conn: Conn,
  holderPid: number,
): Promise<number> {
  const rows = await conn.execute<{ n: number }>(sql`
    with recursive behind(pid) as (
      select ${holderPid}::int
      union
      select a.pid from pg_stat_activity a
      join behind b on b.pid = any(pg_blocking_pids(a.pid))
    )
    select count(*)::int - 1 as n from behind`);
  return (rows as unknown as { n: number }[])[0].n;
}
