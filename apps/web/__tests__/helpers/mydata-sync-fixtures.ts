import { sql } from "drizzle-orm";
import { vi } from "vitest";
import type { Db } from "@opentab/db";
import type {
  ParsedInvoice,
  RequestedDocPage,
} from "@opentab/country-gr/mydata";

interface LineSpec {
  net: string;
  vat: string;
  cat?: string;
}

// Every test that uses these fixtures runs on this day, so none depends on the real date.
// The day stands still, also for PGlite, which reads the same clock; timers and a real PostgreSQL
// keep running. Measure a duration with performance.now().
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00Z") });

/** Default issue date: in the past, because nothing pays a record by itself for a future date. */
export const FIXTURE_DAY = "2026-03-10";

export interface InvoiceSpec {
  type?: string;
  date?: string;
  currency?: string;
  lines?: LineSpec[];
  /** Summary override; defaults to the sums of the lines. */
  net?: string;
  vat?: string;
  gross?: string;
  issuerVat?: string | null;
  issuerName?: string;
  issuerCountry?: string;
  cancelledByMark?: string;
  aa?: string;
  series?: string;
  /** MARKs of the invoices a credit note is correlated with. */
  correlated?: string[];
  /** The client of an issued document; `null` for a retail receipt. */
  counterpartVat?: string | null;
  counterpartName?: string;
  counterpartCountry?: string;
  /** AADE payment method codes, one detail each. */
  paymentTypes?: string[];
  /** What each method states; by default they share the gross. */
  paymentAmounts?: string[];
  /** Extra summary fields, for example fees or withholding. */
  summary?: Partial<ParsedInvoice["invoiceSummary"]>;
}

const cents = (v: string) => Math.round(Number(v) * 100);
const money = (c: number) => (c / 100).toFixed(2);

/** A parsed invoice as the parser returns it. Fictional data only. */
export function invoice(mark: string, spec: InvoiceSpec = {}): ParsedInvoice {
  const lines = spec.lines ?? [{ net: "100.00", vat: "24.00", cat: "1" }];
  const net = money(lines.reduce((s, l) => s + cents(l.net), 0));
  const vat = money(lines.reduce((s, l) => s + cents(l.vat), 0));
  const gross = money(cents(net) + cents(vat));
  return {
    mark,
    ...(spec.cancelledByMark ? { cancelledByMark: spec.cancelledByMark } : {}),
    ...(spec.issuerVat === null
      ? {}
      : {
          issuer: {
            vatNumber: spec.issuerVat ?? "123456789",
            country: spec.issuerCountry ?? "GR",
            branch: "0",
            name: spec.issuerName ?? "Supplier SA",
          },
        }),
    ...(spec.counterpartVat === null
      ? {}
      : {
          counterpart: {
            vatNumber: spec.counterpartVat ?? "987654321",
            country: spec.counterpartCountry ?? "GR",
            branch: "0",
            name: spec.counterpartName ?? "Client SA",
          },
        }),
    ...(spec.paymentTypes
      ? {
          paymentMethods: spec.paymentTypes.map((type, i, all) => {
            const owed = cents(spec.gross ?? gross);
            const share = Math.floor(owed / all.length);
            const rest = owed - share * (all.length - 1);
            return {
              type,
              amount:
                spec.paymentAmounts?.[i] ??
                money(i === all.length - 1 ? rest : share),
            };
          }),
        }
      : {}),
    invoiceHeader: {
      series: spec.series ?? "A",
      aa: spec.aa ?? mark.slice(-4),
      issueDate: spec.date ?? FIXTURE_DAY,
      invoiceType: spec.type ?? "1.1",
      currency: spec.currency ?? "EUR",
      correlatedInvoices: spec.correlated ?? [],
    },
    invoiceDetails: lines.map((l, i) => ({
      lineNumber: String(i + 1),
      netValue: l.net,
      vatCategory: l.cat ?? "1",
      vatAmount: l.vat,
      incomeClassification: [],
      expensesClassification: [],
    })),
    invoiceSummary: {
      totalNetValue: spec.net ?? net,
      totalVatAmount: spec.vat ?? vat,
      totalWithheldAmount: "0.00",
      totalFeesAmount: "0.00",
      totalStampDutyAmount: "0.00",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: "0.00",
      totalGrossValue: spec.gross ?? gross,
      ...spec.summary,
      incomeClassification: [],
      expensesClassification: [],
    },
  } as unknown as ParsedInvoice;
}

export function page(
  invoices: ParsedInvoice[],
  extra: Partial<RequestedDocPage> = {},
): RequestedDocPage {
  return {
    continuation: null,
    invoices,
    cancelledInvoices: [],
    incomeClassifications: [],
    expensesClassifications: [],
    paymentMethods: [],
    rejected: [],
    ...extra,
  };
}

export const token = (n: number) => ({
  nextPartitionKey: `pk${n}`,
  nextRowKey: `rk${n}`,
});

/**
 * Makes the database refuse the row of one MARK: a record that fails before
 * anything is stored, for a reason its content does not explain. Returns the
 * way back.
 */
export async function refuseStoring(db: Db, mark: string) {
  await db.execute(
    sql.raw(`create or replace function refuse_row() returns trigger
      language plpgsql as $$ begin raise 'refused'; end $$`),
  );
  await db.execute(
    sql.raw(`create trigger refuse_row before insert on inbox_item
      for each row when (new.external_ref = '${mark}')
      execute function refuse_row()`),
  );
  return () => db.execute(sql`drop trigger refuse_row on inbox_item`);
}
