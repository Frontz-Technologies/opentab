import { and, asc, eq, inArray } from "drizzle-orm";
import {
  activities,
  documentAttachments,
  documentLines,
  documentLineTaxes,
  documents,
  files,
  users,
} from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";
import { createBill, createDocument, Money, voidBill } from "@/lib/books";
import { updateRecordsAfterAct } from "@/lib/documents/delete-hook";
import { writeBillContent } from "@/lib/documents/bill-fill";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/** A supplier credit reduces what was bought, so it reads with a minus. */
const signed = (kind: string, value: string) =>
  kind === "supplier_credit" && !new Money(value).isZero()
    ? new Money(value).negated().toFixed(2)
    : new Money(value).toFixed(2);

/** The organisation's bills and supplier credits, with the amounts they cost. */
export async function purchasesOf(db: TestDb, orgId: string) {
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.kind, ["bill", "supplier_credit"]),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  return rows.map((d) => ({
    ...d,
    total: signed(
      d.kind,
      new Money(d.payableTotal).plus(d.withholdingTotal).toFixed(2),
    ),
    subtotal: signed(d.kind, d.taxExclusiveTotal),
    taxAmount: signed(d.kind, d.vatTotal),
  }));
}

/** The lines of one purchase, each with its VAT and every other tax it carries. */
export async function purchaseLines(db: TestDb, documentId: string) {
  const lines = await db
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, documentId))
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(eq(documentLineTaxes.documentId, documentId));
  return lines.map((line) => {
    const own = taxes.filter((t) => t.lineId === line.id);
    const vat = own.find((t) => t.taxType === "vat");
    return {
      name: line.name,
      netAmount: new Money(line.netAmount).toFixed(2),
      taxRate: new Money(vat?.rate ?? "0").toFixed(2),
      taxAmount: new Money(vat?.amount ?? "0").toFixed(2),
      others: own
        .filter((t) => t.taxType !== "vat")
        .map((t) => [t.taxType, new Money(t.amount).toFixed(2)]),
    };
  });
}

export interface TypedPurchase {
  contactId?: string | null;
  contactName?: string | null;
  contactVatNumber?: string | null;
  supplierInvoiceNumber?: string | null;
  expenseDate?: string;
  total?: string;
  subtotal?: string;
  taxAmount?: string;
  taxRate?: string;
  /** More than one rate; the amounts above must be their sums. */
  lines?: { net: string; vat: string; rate: string }[];
  currencyCode?: string;
  exchangeRate?: string;
  categoryId?: string | null;
  notes?: string;
  internalNotes?: string;
  counterpartyCountry?: string | null;
  /** Booked by the myDATA sync, not typed. */
  fromTaxOffice?: boolean;
  /** Arrived by mail. */
  fromMail?: boolean;
  /** The key a record's bill is held under. */
  importKey?: string;
  origin?: "manual" | "integration" | "mailbox" | "import";
}

/** A bill a person typed; a minus total makes a supplier credit. */
export async function seedBill(
  db: TestDb,
  orgId: string,
  overrides: TypedPurchase = {},
) {
  const total = new Money(overrides.total ?? "124.00");
  const vat = new Money(overrides.taxAmount ?? "24.00").abs();
  const net = new Money(
    overrides.subtotal ?? total.abs().minus(vat).toFixed(2),
  ).abs();
  const taxId =
    overrides.contactVatNumber === undefined
      ? "123456789"
      : overrides.contactVatNumber;
  const amount = net.toFixed(2);
  const rate = overrides.taxRate ?? (vat.isZero() ? "0.00" : "24.00");
  const origin =
    overrides.origin ??
    (overrides.fromTaxOffice
      ? "integration"
      : overrides.fromMail
        ? "mailbox"
        : "manual");
  const document = {
    orgId,
    kind: total.isNegative() ? "supplier_credit" : "bill",
    origin,
    ...(origin === "integration" && { integration: "mydata" as const }),
    counterpartyCountry: overrides.counterpartyCountry ?? null,
    contactId: overrides.contactId ?? null,
    counterpartyName: overrides.contactName ?? "Typed supplier",
    counterpartyTaxId: taxId,
    number:
      overrides.supplierInvoiceNumber === undefined
        ? "TPY12"
        : overrides.supplierInvoiceNumber || null,
    issueDate: overrides.expenseDate ?? "2026-03-10",
    currencyCode: overrides.currencyCode ?? "EUR",
    exchangeRate: overrides.exchangeRate ?? "1",
    categoryId: overrides.categoryId ?? null,
    notes: overrides.notes ?? null,
    internalNotes: overrides.internalNotes ?? null,
    content: {
      mode: "recorded",
      lines: (
        overrides.lines ?? [{ net: amount, vat: vat.toFixed(2), rate }]
      ).map((l) => ({
        name: "Item",
        quantity: "1",
        unitPrice: l.net,
        netAmount: l.net,
        taxes: [
          {
            taxType: "vat",
            categoryCode: Number(l.rate) === 0 ? "Z" : "S",
            rate: l.rate,
            baseAmount: l.net,
            amount: l.vat,
          },
        ],
      })),
    },
  } satisfies Parameters<typeof createBill>[1]["document"];
  const importIdempotencyKey = overrides.importKey;
  const made = await db.transaction((tx) =>
    total.isNegative()
      ? createDocument(tx as never, { ...document, importIdempotencyKey })
      : createBill(tx as never, { document, importIdempotencyKey }),
  );
  return { id: made.id };
}

/** A person changed the amounts of this bill after it was made. */
export async function editedByPerson(
  db: TestDb,
  orgId: string,
  documentId: string,
) {
  const userId = `editor-${orgId}`;
  await db
    .insert(users)
    .values({ id: userId, name: "Person", email: `${userId}@example.test` })
    .onConflictDoNothing();
  await db.insert(activities).values({
    orgId,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: documentId,
    userId,
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
  });
}

/** The files a purchase holds. */
export async function purchaseFiles(db: TestDb, documentId: string) {
  return db
    .select({
      storageKey: files.storageKey,
      sha256: files.sha256,
      provenance: documentAttachments.provenance,
    })
    .from(documentAttachments)
    .innerJoin(files, eq(files.id, documentAttachments.fileId))
    .where(eq(documentAttachments.documentId, documentId));
}

/** A person voids the bill, as the bill's own action does. */
export async function voidedByPerson(
  db: TestDb,
  orgId: string,
  documentId: string,
) {
  await db.transaction(async (tx) => {
    await voidBill(tx as never, { orgId, documentId, withPayment: false });
    await updateRecordsAfterAct(tx as never, orgId, {
      documentId,
      action: "void",
      purchase: true,
    });
  });
}

/** A person entered a VAT split on a purchase; without `net`, over the same amount owed. */
export async function vatEntered(
  db: TestDb,
  orgId: string,
  documentId: string,
  typed: { rate: string; vat: string; net?: string },
) {
  const [bill] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId));
  const { rate, vat } = typed;
  const net = typed.net ?? new Money(bill.payableTotal).minus(vat).toFixed(2);
  await db.transaction((tx) =>
    writeBillContent(tx as never, orgId, bill, {
      mode: "recorded",
      lines: [
        {
          name: "Item",
          quantity: "1",
          unitPrice: net,
          netAmount: net,
          taxes: [
            {
              taxType: "vat",
              categoryCode: "S",
              rate,
              baseAmount: net,
              amount: vat,
            },
          ],
        },
      ],
    }),
  );
}
