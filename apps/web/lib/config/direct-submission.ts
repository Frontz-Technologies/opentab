// Deployment-level switch for direct e-invoicing submission.
// Unset (or any unrecognised value) means on. Only "off", "false" and "0"
// (trimmed, case-insensitive) turn it off. Read at call time, so a restart
// with a new value is enough and no rebuild is needed.

export const DIRECT_SUBMISSION_DISABLED_CODE = "DIRECT_SUBMISSION_DISABLED";

export function isDirectSubmissionEnabled(): boolean {
  const raw = process.env.EINVOICING_DIRECT_SUBMISSION;
  if (raw === undefined) return true;
  const val = raw.trim().toLowerCase();
  return val !== "off" && val !== "false" && val !== "0";
}
