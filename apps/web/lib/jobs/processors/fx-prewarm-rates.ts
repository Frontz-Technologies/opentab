import { prewarmRates } from "@/lib/fx";
import type { SystemLookups } from "@/lib/tenancy/system";

export async function processFxPrewarmRates(
  system: SystemLookups,
): Promise<void> {
  await prewarmRates((rows) => system.insertFxRates(rows));
}
