import type { z } from "zod";

/** Every code a capability can fail with. The UI translates the code. */
export const CAPABILITY_ERROR_CODES = [
  "invalid_input",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_state",
  "unavailable",
  "idempotency_mismatch",
  "dry_run_unsupported",
  "output_too_large",
  "external_failed",
  "internal",
] as const;

export type CapabilityErrorCode = (typeof CAPABILITY_ERROR_CODES)[number];

export type CapabilityIssue = { path: string; message: string };

/** The error a caller sees. `message` is English text for a model. */
export type CapabilityErrorDto = {
  code: CapabilityErrorCode;
  message: string;
  issues?: CapabilityIssue[];
  nextActions?: string[];
};

/** Thrown by a handler or an after-commit hook for a business failure. */
export class CapabilityError extends Error {
  constructor(
    readonly code: CapabilityErrorCode,
    message: string,
    readonly extra?: { issues?: CapabilityIssue[]; nextActions?: string[] },
  ) {
    super(message);
    this.name = "CapabilityError";
  }
}

/** A failure with a fixed reason word the screen translates; no input in it. */
export function reasonError(
  code: CapabilityErrorCode,
  message: string,
  reason: string,
) {
  return new CapabilityError(code, message, {
    issues: [{ path: "reason", message: reason }],
  });
}

/** Turns a thrown error into the dto; empty arrays are left out. */
export function toErrorDto(e: CapabilityError): CapabilityErrorDto {
  const dto: CapabilityErrorDto = { code: e.code, message: e.message };
  if (e.extra?.issues?.length) dto.issues = e.extra.issues;
  if (e.extra?.nextActions?.length) dto.nextActions = e.extra.nextActions;
  return dto;
}

/** Zod issues as `{ path, message }`; a root issue has the path "input". */
export function issuesFromZod(error: z.ZodError): CapabilityIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join(".") || "input",
    message: issue.message,
  }));
}

/** What the executor returns. It never throws for a business error. */
export type CapabilityResult<O> =
  | { ok: true; data: O; replayed?: true; dryRun?: true }
  | { ok: false; error: CapabilityErrorDto; replayed?: true };
