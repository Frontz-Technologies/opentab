import { and, eq, ne } from "drizzle-orm";
import { contacts, documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  InvalidContentError,
  Money,
  normalizeDocumentNumber,
  ReplayedDocumentError,
  type NewDocument,
} from "@/lib/books";
import { getCountryProvider } from "@/lib/country";
import {
  billsOfSupplier,
  sameNumber,
  WINDOW_DAYS,
  withinDays,
} from "@/lib/inbox";
import { lockOrgWork } from "@/lib/tenancy";
import { cellText } from "../core/cell-text";
import type { ContactIndex } from "../sales/contacts";
import { decideSupplier } from "./supplier";

/** One validated row of a bills file, with its category and rate resolved. */
export type BillRow = Record<string, unknown>;

/** A row the importer itself refuses; `key` is a message key of "import". */
export class BillRefused extends Error {
  constructor(
    readonly key: string,
    readonly values: Record<string, string> = {},
  ) {
    super(key);
    this.name = "BillRefused";
  }
}

/**
 * The country rate within a cent of the stated VAT, the nearest; else the
 * average.
 */
function rateOf(
  net: InstanceType<typeof Money>,
  vat: InstanceType<typeof Money>,
  countryRates: readonly number[],
): string {
  if (vat.isZero()) return "0.00";
  const off = (rate: number) => net.times(rate).div(100).minus(vat).abs();
  const [near] = countryRates
    .filter((rate) => rate > 0 && off(rate).lte("0.01"))
    .sort((a, b) => off(a).cmp(off(b)));
  return near === undefined
    ? vat.times(100).div(net).toFixed(2)
    : near.toFixed(2);
}

/**
 * The file's amounts as one stated line. The total is what counts: up to two
 * cents off net plus VAT go to the net, more is refused.
 */
function billContent(
  row: BillRow,
  name: string,
  countryRates: readonly number[],
): NewDocument["content"] {
  const total = new Money(String(row.total));
  const vat = new Money(cellText(row.taxAmount) || "0");
  const stated = new Money(cellText(row.subtotal) || total.minus(vat));
  if (stated.plus(vat).minus(total).abs().gt("0.02")) {
    throw new BillRefused("errorTotalDiffers", {
      number: name,
      fileTotal: total.toFixed(2),
      linesTotal: stated.plus(vat).toFixed(2),
    });
  }
  const net = total.minus(vat);
  if (net.isZero() && !vat.isZero()) throw new BillRefused("errorRowRefused");
  const rate = rateOf(net, vat, countryRates);
  if (new Money(rate).gt(100)) {
    throw new BillRefused("errorVatRate", { number: name, rate });
  }
  const netAmount = net.toFixed(2);
  return {
    mode: "recorded",
    lines: [
      {
        name,
        quantity: "1",
        unitPrice: netAmount,
        netAmount,
        taxes: [
          {
            taxType: "vat",
            categoryCode: vat.isZero() ? "Z" : "S",
            rate,
            baseAmount: netAmount,
            amount: vat.toFixed(2),
          },
        ],
      },
    ],
  };
}

async function countryRates(tx: Db, orgId: string): Promise<number[]> {
  const [org] = await tx
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  const { vatRates } = getCountryProvider(org.country);
  return vatRates.map((v) => Number(v.rate));
}

async function documentOf(
  tx: Db,
  orgId: string,
  row: BillRow,
  contactId: string | null,
): Promise<NewDocument> {
  const taxId = cellText(row.supplierVat) || null;
  const supplier = cellText(row.supplierName) || taxId;
  const number = cellText(row.supplierInvoiceNumber) || null;
  return {
    orgId,
    kind: "bill",
    origin: "import",
    contactId,
    counterpartyName: supplier,
    counterpartyTaxId: taxId,
    number,
    issueDate: String(row.expenseDate),
    currencyCode: String(row.currencyCode),
    exchangeRate: String(row.__exchangeRate),
    rateBase: row.__rateBase ? String(row.__rateBase) : undefined,
    categoryId: (row.__categoryId as string | null) ?? null,
    notes: cellText(row.notes) || null,
    content: billContent(
      row,
      supplier ?? number ?? String(row.expenseDate),
      await countryRates(tx, orgId),
    ),
  };
}

/**
 * Whether this bill is there already, however it came in: same supplier and
 * number, same total, and a date near enough to be no next year's invoice.
 */
async function billIsThere(
  tx: Db,
  orgId: string,
  document: NewDocument,
  total: string,
): Promise<boolean> {
  const { number, issueDate } = document;
  if (!number || !document.counterpartyName) return false;
  const where = and(
    ne(documents.status, "void"),
    eq(documents.numberKey, normalizeDocumentNumber(number)),
  );
  const live = await billsOfSupplier(tx, orgId, document, where);
  // A linked supplier abroad is saved with its country; an older bill may not be.
  const [contact] = document.contactId
    ? await tx
        .select({ country: contacts.countryCode })
        .from(contacts)
        .where(
          and(eq(contacts.orgId, orgId), eq(contacts.id, document.contactId)),
        )
    : [];
  if (contact?.country) {
    const abroad = { ...document, counterpartyCountry: contact.country };
    live.push(...(await billsOfSupplier(tx, orgId, abroad, where)));
  }
  return live.some(
    (bill) =>
      !!bill.number &&
      sameNumber(bill.number, number) &&
      new Money(bill.payableTotal).eq(total) &&
      withinDays(bill.issueDate, issueDate, WINDOW_DAYS),
  );
}

/** A replay of this very row is answered by the books, not refused here. */
async function isReplay(tx: Db, orgId: string, key: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.importIdempotencyKey, key)),
    );
  return !!row;
}

/**
 * Saves one row as a bill, paid when it has a payment date, in the caller's
 * transaction. The same row again changes nothing.
 */
export async function writeBill(
  tx: Db,
  orgId: string,
  row: BillRow,
  key: string,
  index: ContactIndex,
): Promise<"created" | "exists"> {
  // The turn mail and sync take, so neither books this invoice meanwhile.
  await lockOrgWork(tx, "documents", orgId);
  const supplier = decideSupplier(index, row);
  const contactId = supplier?.kind === "found" ? supplier.contact.id : null;
  const document = await documentOf(tx, orgId, row, contactId);
  // A row imported before is never refused for its contact or its number.
  if (!(await isReplay(tx, orgId, key))) {
    if (supplier?.kind === "ambiguous") {
      throw new BillRefused("errorContactAmbiguous", {
        name: supplier.name,
        contacts: supplier.contacts.map((c) => c.displayName).join(", "),
      });
    }
    if (await billIsThere(tx, orgId, document, String(row.total))) {
      throw new BillRefused("errorBillThere", { number: document.number! });
    }
  }
  try {
    const made = await createBill(tx, {
      document,
      paidOn: cellText(row.paymentDate) || undefined,
      importIdempotencyKey: key,
    });
    return made.created ? "created" : "exists";
  } catch (e) {
    // The bill of this row is there, changed since (voided, or unpaid now).
    if (
      e instanceof ReplayedDocumentError ||
      (e instanceof InvalidContentError && e.code === "invalid_status")
    ) {
      return "exists";
    }
    throw e;
  }
}
