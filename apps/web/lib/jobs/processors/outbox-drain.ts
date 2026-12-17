import { createLogger } from "@/lib/logging";
import { drainOutbox } from "../outbox";

const log = createLogger("job:outbox-drain");

/**
 * Runs every minute from the worker; the only delivery path for outbox rows.
 * A failing row is backed off inside drainOutbox, so this job itself does not
 * throw for a bad row.
 */
export async function processOutboxDrain(): Promise<{
  sent: number;
  failed: number;
  dead: number;
}> {
  const result = await drainOutbox();
  if (result.sent + result.failed + result.dead > 0) {
    log.info("outbox drained", { ...result });
  }
  return result;
}
