import { createLockClient } from "@opentab/db";

let client: ReturnType<typeof createLockClient> | undefined;

/**
 * Runs `fn` holding a database lock that every process shares, so two first
 * visits to the demo take turns. The lock goes on commit, rollback or a
 * dropped connection. It has its own pool: `fn` uses the app pool while the
 * waiter holds a lock connection.
 */
export async function withDemoLock<T>(fn: () => Promise<T>): Promise<T> {
  client ??= createLockClient(process.env.DATABASE_URL!);
  return client.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('demo-account', 0))`;
    return fn();
  });
}
