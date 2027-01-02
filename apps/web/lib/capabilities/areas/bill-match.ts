import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts, documents } from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import {
  billCheckSchema,
  saleFormFigures,
  type BillCheckValues,
} from "@/lib/entities";
import {
  identityFromFields,
  isExisting,
  labelTargets,
  reconcileDocument,
} from "@/lib/inbox";
import { defineCapability } from "../core/define";

const SHOWN = 3;

const output = z.object({
  match: z
    .object({
      kind: z.enum(["same", "similar"]),
      intro: z.enum(["introSame", "introDiffers", "introMay"]),
      items: z.array(
        z.object({
          id: z.uuid(),
          type: z.enum(["purchase", "source"]),
          number: z.string().nullable(),
          day: z.string().nullable(),
          amount: z.string().nullable(),
          currency: z.string().nullable(),
          /** `ours` is the stored document, `theirs` what was typed. */
          differences: z.array(
            z.object({
              field: z.enum([
                "amount",
                "vat",
                "owed",
                "withheld",
                "currency",
                "date",
                "number",
                "party",
                "kind",
              ]),
              ours: z.string().nullable(),
              theirs: z.string().nullable(),
            }),
          ),
        }),
      ),
      /** Matches beyond the ones listed. */
      more: z.number().int(),
    })
    .nullable(),
});

/** What the typed lines add up to; null where they do not say. */
function totalsOf(f: BillCheckValues) {
  if (f.lines.length === 0) return { total: null, taxAmount: null };
  // A line whose rate the document did not show: its VAT is unknown, and so is
  // the total when prices exclude it.
  const unrated = f.lines.some((l) => l.taxRate.trim() === "");
  const { totals } = saleFormFigures(
    f.lines.map((l) => ({ ...l, taxRate: l.taxRate || "0" })) as never,
    f.pricesIncludeTax,
    f.currencyCode,
  );
  const sign = f.kind === "supplier_credit" ? -1 : 1;
  const signed = (v: string) => (sign * Number(v)).toFixed(2);
  return {
    total: unrated && !f.pricesIncludeTax ? null : signed(totals.total),
    taxAmount: unrated ? null : signed(totals.taxAmount),
  };
}

export const checkBillMatch = defineCapability({
  name: "check_bill_match",
  entity: "bill",
  operation: "act",
  action: "check_match",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.write",
  surfaces: ["web"],
  title: "Look for an expense the user has already",
  description:
    "The documents a typed expense, or a receipt just read, may already be. Writes nothing.",
  input: billCheckSchema,
  output,
  handler: async ({ db, principal, org }, f) => {
    const { orgId } = principal;
    // An open form that was saved before (the answer was lost) is not compared
    // with its own expense.
    const [saved] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.importIdempotencyKey, `form:${f.attemptId}`),
        ),
      );
    if (saved) return { match: null };
    const [contact] = f.contactId
      ? await selectContactsWithVat(db, org.countryCode, {
          displayName: contacts.displayName,
          countryCode: contacts.countryCode,
        })
          .where(and(eq(contacts.id, f.contactId), eq(contacts.orgId, orgId)))
          .then((rows) => rows.map(withVatNumber))
      : [];
    const { total, taxAmount } = totalsOf(f);
    // The same rule as at the save, so both judge the same document.
    const identity = identityFromFields(
      {
        direction: "purchase",
        docType: Number(total) < 0 ? "credit_note" : "invoice",
        partyTaxId: f.supplierTaxId || contact?.vatNumber,
        partyCountry: contact?.countryCode,
        partyName: f.supplierName || contact?.displayName,
        number: f.number,
        issueDate: f.issueDate || null,
        currency: f.currencyCode,
        amount: total,
        bookedVat: taxAmount,
      },
      org.countryCode,
    );
    const decision = await reconcileDocument(db, orgId, identity);
    if (!decision || !isExisting(decision)) return { match: null };

    const review = decision.kind === "review" ? decision : null;
    const targets =
      decision.kind === "review" ? decision.candidates : [decision.target];
    const labels = await labelTargets(orgId, targets, db);
    return {
      match: {
        kind: review ? ("similar" as const) : ("same" as const),
        intro: !review
          ? ("introSame" as const)
          : review.reason === "values_differ" ||
              review.reason === "source_differs"
            ? ("introDiffers" as const)
            : ("introMay" as const),
        items: labels.slice(0, SHOWN).map(({ party: _party, ...label }) => {
          const isLabel = (a: (typeof targets)[number]) =>
            "id" in a && a.type === label.type && a.id === label.id;
          // Without a list per candidate, the differences are those of the first.
          const found = review?.each?.find((e) => isLabel(e.target));
          const first = review?.candidates[0];
          return {
            ...label,
            differences:
              found?.differences ??
              (first && isLabel(first) ? review!.differences : []),
          };
        }),
        more: Math.max(0, labels.length - SHOWN),
      },
    };
  },
});
