import type { MydataSyncTrigger } from "@/lib/jobs/types";

export type MydataSyncStatus =
  | "completed"
  | "partial"
  | "rate_limited"
  | "credentials_removed"
  | "auth_blocked"
  | "superseded";

export interface MydataSyncResult {
  status: MydataSyncStatus;
  /** The run stopped at its page cap and a follow-up run is needed. */
  more: boolean;
}

export async function runMydataSync(
  _orgId: string,
  _opts: { trigger: MydataSyncTrigger },
): Promise<MydataSyncResult> {
  throw new Error("not implemented");
}
