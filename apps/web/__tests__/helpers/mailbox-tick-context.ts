import type { Db } from "@opentab/db";
import type { MailboxTickContext } from "@/lib/mailbox/tick";
import { system } from "@/lib/tenancy/system";

/**
 * What `defineSystemJob` hands the mailbox tick: the real `system` (the test
 * must mock `@/lib/tenancy/system-pool` to the test db) and a fan-out that
 * opens each organisation's scope on the test db and records the orgs.
 */
export function tickContext(db: Db, scopes: string[] = []): MailboxTickContext {
  return {
    system,
    forEachOrg: async (orgIds, fn) => {
      const failed: string[] = [];
      for (const orgId of orgIds) {
        scopes.push(orgId);
        try {
          await fn(orgId, (run) => run(db));
        } catch {
          failed.push(orgId);
        }
      }
      return { failed };
    },
  };
}
