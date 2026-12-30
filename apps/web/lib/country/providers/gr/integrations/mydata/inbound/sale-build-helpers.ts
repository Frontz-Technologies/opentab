// What the builder of a synced sale needs: the key of a MARK, dates, the
// currency check, and the books' refusals as codes of the sync.

import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DocumentConflictError, PeriodClosedError } from "@/lib/books";
import { documentPolicy, paidByCashOrCard } from "./document-policy";
import { BuildError } from "./received-builder";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";

/** Days from the issue date to the due date: AADE has none. */
const DUE_DAYS = 30;

/** One key per organisation, source and MARK. */
export function invoiceIdempotencyKey(
  orgId: string,
  source: string,
  mark: string,
  label = "mydata-invoice",
): string {
  return createHash("sha256")
    .update(`${orgId}\n${label}\n${source}\n${mark}`)
    .digest("hex");
}

export const plusDays = (isoDate: string, days: number) =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** AADE amounts are euro; an organisation on another base would mix units. */
export async function assertEuroOrganisation(
  db: Db,
  orgId: string,
): Promise<void> {
  const [org] = await db
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if ((org?.currency ?? "EUR") !== "EUR") {
    throw new BuildError("org_currency_not_eur");
  }
}

/** Retail receipts and cash or card sales are paid on the spot. */
export function isPaidOnSpot(invoice: ParsedInvoice): boolean {
  return (
    documentPolicy(invoice.invoiceHeader.invoiceType, "issued").paidOnSpot ||
    paidByCashOrCard((invoice.paymentMethods ?? []).map((p) => p.type))
  );
}

/** The refusals of the books that mean this row cannot be built now, as codes of the sync. */
export function buildErrorOf(e: unknown): unknown {
  if (e instanceof PeriodClosedError) return new BuildError("period_closed");
  if (e instanceof DocumentConflictError) {
    if (e.code === "duplicate") return new BuildError("number_conflict");
    return new BuildError(
      /vat_(exempt|o)$/.test(e.constraint ?? "")
        ? "exemption_reason_required"
        : "document_refused",
    );
  }
  return e;
}
