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
 * How many sessions wait for the locks of `holderPid`, directly or behind
 * another waiter. Test files share one server, so a count over all sessions
 * would include the sends of a file that runs at the same time.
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
