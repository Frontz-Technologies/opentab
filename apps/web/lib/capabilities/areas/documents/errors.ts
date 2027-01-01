import {
  ACTIONS,
  DIRECTION,
  DocumentConflictError,
  DocumentNotFoundError,
  FileInUseError,
  InvalidContentError,
  InvalidLinkError,
  InvalidSearchError,
  InvalidTotalsInputError,
  InvalidTransitionError,
  PayerPeriodClosedError,
  PaymentRefusedError,
  PeriodClosedError,
  ReplayedDocumentError,
  type Kind,
} from "@/lib/books";
import { CapabilityError } from "../../core/errors";

const STATE_REASONS =
  "total_below_committed currency_locked recorded_amounts source_file_locked invalid_status empty_document over_credit void_document target_state external_target not_payable exceeds_open_balance payment_voided period_closed not_a_transition several_payments amount_locked external_document too_soon not_unclear send_running cancel_running nothing_to_cancel mark_unverified not_at_authority unknown_integration no_credentials no_lookup_input file_in_use file_gone quote_rate_outdated".split(
    " ",
  );

const CONFLICTS = ["stale_rate", "changed_elsewhere"];

export const notFound = (what = "Document") =>
  new CapabilityError("not_found", `${what} not found`);

const nextName = (kind: Kind, action: string) =>
  action === "restore" || ACTIONS[kind].some((e) => e.action === action)
    ? `${action}_${kind}`
    : action;

export const refuse = (
  reason: string,
  other?: "conflict",
  amount?: {
    path: "remaining" | "minimum" | "line" | "documentId" | "inboxId";
    value?: string;
  },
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

/**
 * A sale issued elsewhere is the other tool's to void (a sync does it through
 * lib/books), except one imported from a file.
 */
export function refuseExternalVoid(
  kind: Kind,
  action: string,
  row: { issuer: string; origin: string },
) {
  if (
    action === "void" &&
    row.issuer === "external" &&
    DIRECTION[kind] === "sale" &&
    row.origin !== "import"
  ) {
    throw refuse("external_document");
  }
}

/** `minimum` is the lowest payable total that fits; `line` the line at fault. */
function refuseContent(e: InvalidContentError) {
  const other = CONFLICTS.includes(e.code) ? "conflict" : undefined;
  if (e instanceof FileInUseError) {
    return refuse(e.code, other, { path: "documentId", value: e.documentId });
  }
  if (e.line !== undefined) {
    return refuse(e.code, other, { path: "line", value: String(e.line) });
  }
  return refuse(e.code, other, { path: "minimum", value: e.minimum });
}

/** Names the period, so a screen can say which dates are locked. */
function refusePeriod(e: PeriodClosedError) {
  return new CapabilityError(
    "invalid_state",
    `Refused: the period ${e.startsOn} to ${e.endsOn} is closed`,
    {
      issues: [
        {
          path: "reason",
          message:
            e instanceof PayerPeriodClosedError
              ? "payment_period_closed"
              : "period_closed",
        },
        { path: "periodStart", message: e.startsOn },
        { path: "periodEnd", message: e.endsOn },
      ],
    },
  );
}

function refuseConflict(e: DocumentConflictError) {
  if (e.constraint === "document_contact_fk") return refuseMissingContact();
  return refuse(e.code, e.code === "duplicate" ? "conflict" : undefined);
}

/** A contact that does not exist, or was deleted since it was picked. */
function refuseMissingContact() {
  return new CapabilityError(
    "invalid_input",
    "Refused: there is no contact with this contactId. Find it with search(contact).",
    {
      issues: [
        { path: "reason", message: "reference" },
        { path: "contactId", message: "reference" },
      ],
    },
  );
}

/** `kind` names the calls to try next and the statuses of a search; a payment has none. */
export function translate(e: unknown, kind?: Kind): unknown {
  if (e instanceof DocumentNotFoundError) return notFound();
  if (e instanceof PeriodClosedError) return refusePeriod(e);
  if (e instanceof InvalidTransitionError) {
    // Only a document that is not deleted refuses a restore.
    const restored = e.action === "restore";
    return new CapabilityError(
      "invalid_state",
      `Cannot ${e.action} a ${e.kind} that is ${e.status}; allowed: ${e.allowed.join(", ") || "none"}`,
      {
        nextActions: e.allowed.map((a) => (kind ? nextName(kind, a) : a)),
        ...(restored && {
          issues: [{ path: "reason", message: `already_restored_${e.kind}` }],
        }),
      },
    );
  }
  if (e instanceof ReplayedDocumentError) {
    const next =
      e.state === "draft"
        ? "issue"
        : e.state === "unpaid"
          ? "record_payment"
          : "restore";
    return new CapabilityError(
      "conflict",
      `An earlier call with this attempt made document ${e.documentId}, which is ${e.state}`,
      {
        issues: [
          { path: "reason", message: `replayed_${e.state}` },
          { path: "documentId", message: e.documentId },
        ],
        nextActions: [kind ? nextName(kind, next) : next],
      },
    );
  }
  if (e instanceof PaymentRefusedError) {
    if (e.code === "payment_not_found") return notFound("Payment");
    return refuse(
      e.code,
      undefined,
      e.remaining ? { path: "remaining", value: e.remaining } : undefined,
    );
  }
  if (e instanceof InvalidContentError) return refuseContent(e);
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
  if (e instanceof DocumentConflictError) return refuseConflict(e);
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
  const db = e as { code?: string; cause?: { code?: string } };
  const sql = db.cause?.code ?? db.code ?? "";
  if (/^22|^23502$/.test(sql)) return refuse("invalid_value");
  if (e instanceof Error && e.message.endsWith("is not a status change")) {
    return refuse("not_a_transition");
  }
  return e;
}
