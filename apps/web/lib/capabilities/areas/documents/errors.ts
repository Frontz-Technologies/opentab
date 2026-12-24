import {
  ACTIONS,
  DocumentConflictError,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  InvalidSearchError,
  InvalidTotalsInputError,
  InvalidTransitionError,
  PaymentRefusedError,
  PeriodClosedError,
  type Kind,
} from "@/lib/books";
import { CapabilityError } from "../../core/errors";

const STATE_REASONS =
  "total_below_committed currency_locked recorded_amounts source_file_locked invalid_status empty_document over_credit void_document target_state not_payable exceeds_open_balance payment_voided period_closed not_a_transition".split(
    " ",
  );

export const notFound = () =>
  new CapabilityError("not_found", "Document not found");

const nextName = (kind: Kind, action: string) =>
  action === "restore" || ACTIONS[kind].some((e) => e.action === action)
    ? `${action}_${kind}`
    : action;

/** A refusal with a fixed text: the reason word, and the amount that would fit, are all that leave. */
const refuse = (
  reason: string,
  other?: "conflict",
  amount?: { path: "remaining" | "minimum"; value?: string },
) =>
  new CapabilityError(
    STATE_REASONS.includes(reason)
      ? "invalid_state"
      : (other ?? "invalid_input"),
    `Refused: ${reason.replace(/_/g, " ")}`,
    {
      issues: [
        { path: "reason", message: reason },
        ...(amount?.value
          ? [{ path: amount.path, message: amount.value }]
          : []),
      ],
    },
  );

/** What lib/books throws, as a typed CapabilityError: fixed text, a reason word, no raw text. */
export function translate(e: unknown, kind: Kind): unknown {
  if (e instanceof DocumentNotFoundError) return notFound();
  if (e instanceof PeriodClosedError) return refuse("period_closed");
  if (e instanceof InvalidTransitionError) {
    return new CapabilityError(
      "invalid_state",
      `Cannot ${e.action} a ${e.kind} that is ${e.status}; allowed: ${e.allowed.join(", ") || "none"}`,
      { nextActions: e.allowed.map((a) => nextName(kind, a)) },
    );
  }
  if (e instanceof PaymentRefusedError) {
    return e.code === "payment_not_found" ? notFound() : refuse(e.code);
  }
  if (e instanceof InvalidContentError) {
    return refuse(e.code, undefined, { path: "minimum", value: e.minimum });
  }
  if (e instanceof InvalidLinkError) {
    return refuse(e.code, undefined, { path: "remaining", value: e.remaining });
  }
  if (e instanceof InvalidSearchError) {
    return new CapabilityError(
      "invalid_input",
      e.code === "unknown_status"
        ? `Unknown status for a ${kind}; use one of: ${e.allowed.join(", ")}`
        : `Refused: ${e.code.replace(/_/g, " ")}`,
      { issues: [{ path: "reason", message: e.code }] },
    );
  }
  if (e instanceof DocumentConflictError) {
    return refuse(e.code, e.code === "duplicate" ? "conflict" : undefined);
  }
  return translateOther(e);
}

function translateOther(e: unknown): unknown {
  const decimal = e instanceof Error && e.message.startsWith("[DecimalError]");
  if (
    decimal ||
    e instanceof InvalidTotalsInputError ||
    e instanceof RangeError
  ) {
    return refuse("invalid_amount");
  }
  // Bad format (22xxx) or a missing value (23502): never the database text.
  const db = e as { code?: string; cause?: { code?: string } };
  const sql = db.cause?.code ?? db.code ?? "";
  if (/^22|^23502$/.test(sql)) return refuse("invalid_value");
  if (e instanceof Error && e.message.endsWith("is not a status change")) {
    return refuse("not_a_transition");
  }
  return e;
}
