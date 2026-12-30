import { and, asc, eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  applyTransition,
  contentOf,
  createDocument,
  createSale,
  recordPayment,
} from "@/lib/books";
import { toDocumentLines, type FormLine } from "@/lib/invoicing";
import type { Rng } from "./rng";

const day = (d: Date): string => d.toISOString().slice(0, 10);

type DemoInvoice = {
  contactId: string;
  lines: FormLine[];
  issueDate: Date;
  dueDate: Date;
  /** 1 draft, 2 sent, 4 paid, 5 cancelled. */
  status: 1 | 2 | 4 | 5;
  partPaid: boolean;
  sentAt: Date | null;
  paidAt: Date | null;
};

/** One demo invoice through the same writers a person uses: draft, issue, send, payment or void. */
export async function seedDocumentInvoice(
  db: Db,
  orgId: string,
  inv: DemoInvoice,
): Promise<void> {
  const issued = inv.status !== 1;
  const made = await createSale(db, {
    issue: issued,
    now: inv.issueDate,
    document: {
      orgId,
      kind: "invoice",
      origin: "manual",
      contactId: inv.contactId,
      issueDate: day(inv.issueDate),
      dueDate: day(inv.dueDate),
      currencyCode: "EUR",
      content: { mode: "computed", lines: toDocumentLines(inv.lines) },
    },
  });
  const documentId = made.id;
  const step = (action: string, now: Date) =>
    applyTransition(db, { orgId, documentId, action, now });
  if (inv.sentAt && issued) await step("send", inv.sentAt);
  if (inv.status === 5) await step("void", inv.issueDate);
  if (inv.status === 4 || (inv.status === 2 && inv.partPaid)) {
    const total = made.totals.payableTotal;
    const amount = inv.status === 4 ? total : (Number(total) * 0.4).toFixed(2);
    await recordPayment(db, {
      orgId,
      direction: "in",
      paidOn: day(inv.paidAt ?? inv.issueDate),
      amount,
      currencyCode: "EUR",
      contactId: inv.contactId,
      allocations: [{ documentId, amount }],
    });
  }
}

/** Credit notes for up to `count` issued invoices, each refunding the largest line. */
export async function seedDocumentCreditNotes(
  db: Db,
  orgId: string,
  rng: Rng,
  count: number,
  reasons: readonly string[],
): Promise<number> {
  const candidates = await db
    .select()
    .from(schema.documents)
    .where(
      and(
        eq(schema.documents.orgId, orgId),
        eq(schema.documents.kind, "invoice"),
        eq(schema.documents.status, "issued"),
      ),
    )
    .orderBy(asc(schema.documents.number));
  if (candidates.length === 0) return 0;
  const picked = candidates
    .map((row) => ({ row, sort: rng.next() }))
    .sort((a, b) => a.sort - b.sort)
    .map(({ row }) => row)
    .slice(0, Math.min(count, candidates.length));

  let made = 0;
  for (const inv of picked) {
    const lines = await db
      .select()
      .from(schema.documentLines)
      .where(
        and(
          eq(schema.documentLines.orgId, orgId),
          eq(schema.documentLines.documentId, inv.id),
        ),
      );
    const line = lines.reduce((a, b) =>
      Number(a.netAmount) >= Number(b.netAmount) ? a : b,
    );
    const [tax] = await db
      .select()
      .from(schema.documentLineTaxes)
      .where(
        and(
          eq(schema.documentLineTaxes.orgId, orgId),
          eq(schema.documentLineTaxes.lineId, line.id),
        ),
      );
    const issueDate = new Date(inv.issueDate);
    issueDate.setDate(issueDate.getDate() + rng.int(3, 21));
    const reason = rng.pick([...reasons]);
    const credit = await createSale(db, {
      issue: true,
      now: issueDate,
      credits: [{ toDocumentId: inv.id }],
      document: {
        orgId,
        kind: "credit_note",
        origin: "manual",
        contactId: inv.contactId,
        issueDate: day(issueDate),
        currencyCode: inv.currencyCode,
        reason,
        content: {
          mode: "computed",
          lines: [
            {
              name: line.name,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              unitCode: line.unitCode,
              taxes: [
                {
                  taxType: "vat",
                  categoryCode: tax.categoryCode,
                  rate: tax.rate,
                },
              ],
            },
          ],
        },
      },
    });
    await applyTransition(db, {
      orgId,
      documentId: credit.id,
      action: "send",
      now: new Date(issueDate.getTime() + 60 * 60 * 1000),
    });
    made++;
  }
  return made;
}

const quoteLine = (quantity: string, unitPrice: string, rate = "24") => ({
  name: "Consulting",
  quantity,
  unitPrice,
  taxes: [{ taxType: "vat" as const, categoryCode: "S" as const, rate }],
});

/** The sample quotes: a draft of 124.00, a sent one of 180.50, an accepted one of 123.99. */
const DEMO_QUOTES = [
  { steps: [], lines: [quoteLine("1", "100.00")] },
  {
    steps: ["send"],
    lines: [quoteLine("1", "100.00"), quoteLine("1", "50.00", "13")],
  },
  {
    steps: ["send", "accept"],
    lines: Array.from({ length: 3 }, () => quoteLine("1", "33.33")),
  },
] as const;

/** One quote per state a visitor can act on; returns how many were made. */
export async function seedDocumentQuotes(
  db: Db,
  orgId: string,
  clients: readonly { id: string }[],
  today: Date,
): Promise<number> {
  if (clients.length === 0) {
    throw new Error("The demo needs clients before it can seed quotes");
  }
  const validUntil = new Date(today);
  validUntil.setDate(validUntil.getDate() + 30);
  for (const [i, quote] of DEMO_QUOTES.entries()) {
    const { id: documentId } = await createDocument(db, {
      orgId,
      kind: "quote",
      origin: "manual",
      contactId: clients[i % clients.length].id,
      issueDate: day(today),
      validUntil: day(validUntil),
      currencyCode: "EUR",
      content: contentOf("computed", [...quote.lines]),
    });
    for (const action of quote.steps) {
      await applyTransition(db, { orgId, documentId, action, now: today });
    }
  }
  return DEMO_QUOTES.length;
}
