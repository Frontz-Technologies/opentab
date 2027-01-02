import type { Db } from "@opentab/db";
import type { MailboxTickContext } from "@/lib/mailbox/tick";
import { system } from "@/lib/tenancy/system";

/** What `defineSystemJob` hands the tick; the test must mock `@/lib/tenancy/system-pool`. */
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
