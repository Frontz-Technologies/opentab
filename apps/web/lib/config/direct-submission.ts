// EINVOICING_DIRECT_SUBMISSION defaults to on; only "off", "false", "0"
// (trimmed, case-insensitive) disable it. Read at call time, restart applies.

export const DIRECT_SUBMISSION_DISABLED_CODE = "DIRECT_SUBMISSION_DISABLED";

export function isDirectSubmissionEnabled(): boolean {
  const raw = process.env.EINVOICING_DIRECT_SUBMISSION;
  if (raw === undefined) return true;
  const val = raw.trim().toLowerCase();
  return val !== "off" && val !== "false" && val !== "0";
}
