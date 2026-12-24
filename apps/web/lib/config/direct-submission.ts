// EINVOICING_DIRECT_SUBMISSION is off by default; only "on", "true" or "1"
// (trimmed, case-insensitive) turn it on. Read at call time, restart applies.

export const DIRECT_SUBMISSION_DISABLED_CODE = "DIRECT_SUBMISSION_DISABLED";

export function isDirectSubmissionEnabled(): boolean {
  const val = (process.env.EINVOICING_DIRECT_SUBMISSION ?? "")
    .trim()
    .toLowerCase();
  return val === "on" || val === "true" || val === "1";
}
