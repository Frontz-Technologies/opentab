import {
  ACTIONS,
  DocumentConflictError,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  InvalidTotalsInputError,
  InvalidTransitionError,
  PaymentRefusedError,
  PeriodClosedError,
  type Kind,
} from "@/lib/books";
import { CapabilityError, reasonError } from "../../core/errors";

const STATE_REASONS =
  "total_below_committed currency_locked recorded_amounts source_file_locked invalid_status empty_document over_credit void_document target_state not_payable exceeds_open_balance payment_voided period_closed not_a_transition".split(
    " ",
  );

export const notFound = () =>
  new CapabilityError("not_found", "Document not found");

/** The capability that does an action on this kind; a hint the map names (void_payment) stays as it is. */
const nextName = (kind: Kind, action: string) =>
  action === "restore" || ACTIONS[kind].some((e) => e.action === action)
    ? `${action}_${kind}`
    : action;

/** A refusal with a fixed text: the reason word is the only detail that leaves. */
const refuse = (reason: string, other?: "conflict") =>
  reasonError(
    STATE_REASONS.includes(reason)
      ? "invalid_state"
      : (other ?? "invalid_input"),
    `Refused: ${reason.replace(/_/g, " ")}`,
    reason,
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
  if (
    e instanceof InvalidContentError ||
    e instanceof InvalidLinkError ||
    e instanceof PaymentRefusedError
  ) {
    return e.code === "payment_not_found" ? notFound() : refuse(e.code);
  }
  if (e instanceof DocumentConflictError) {
    return refuse(e.code, e.code === "duplicate" ? "conflict" : undefined);
  }
  return translateOther(e);
}

/** Library and database errors that carry text of their own. */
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
