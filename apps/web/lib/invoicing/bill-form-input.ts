import type { BillFormValues } from "@/lib/entities";
import { textOrBlank } from "./sale-form-input";
import { toDocumentLines, type SaleLine } from "./sale-lines";
// Client-safe files of the books module: the form imports this file, and the
// module's index also holds server-only code.
import { contentOf } from "@/lib/books/echo";
import { Money } from "@/lib/books/money";
import { computeDocument, totalsFromRows } from "@/lib/books/totals";

/** The form's texts under the names the capabilities use; blank is null. */
function headerOf(form: BillFormValues) {
  return {
    contactId: form.contactId,
    counterpartyName: textOrBlank(form.supplierName),
    counterpartyTaxId: textOrBlank(form.supplierTaxId),
    number: textOrBlank(form.number),
    issueDate: form.issueDate,
    currencyCode: form.currencyCode,
    pricesIncludeTax: form.pricesIncludeTax,
    categoryId: form.categoryId,
    notes: textOrBlank(form.notes),
    internalNotes: textOrBlank(form.internalNotes),
    paidOn: form.paidOn,
  };
}

type FormLine = BillFormValues["lines"][number];
type TaxType = NonNullable<FormLine["otherTaxes"]>[number]["taxType"];
type StoredVat = FormLine["storedVat"];

/** What the form's VAT controls show for a stored VAT row (null: no row). */
function shownVat(vat: StoredVat) {
  return {
    taxCategory: FORM_CATEGORY[vat?.categoryCode ?? "Z"] ?? "standard",
    taxRate: new Money(vat?.rate ?? 0).toFixed(),
    exemptionReasonCode: vat?.exemptionReasonCode ?? null,
    exemptionReasonText: vat?.exemptionReasonText ?? null,
  };
}

/**
 * The VAT rows of a line. While the person has not touched its VAT they are the
 * stored ones: the form's choices are coarser than a stored category.
 */
function vatRowsOf(line: FormLine, typed: SaleLine["taxes"]) {
  const stored = line.storedVat;
  if (stored === undefined) return typed;
  const shown = shownVat(stored);
  const untouched =
    line.taxCategory === shown.taxCategory &&
    line.taxRate === shown.taxRate &&
    (line.exemptionReasonCode ?? null) === shown.exemptionReasonCode &&
    (line.exemptionReasonText ?? null) === shown.exemptionReasonText;
  if (!untouched) return typed;
  if (stored === null) return [];
  const { exemptionReasonCode: code, exemptionReasonText: text } = stored;
  return [
    {
      taxType: "vat" as const,
      categoryCode: stored.categoryCode,
      rate: stored.rate,
      ...(code && { exemptionReasonCode: code }),
      ...(text && { exemptionReasonText: text }),
    },
  ];
}

/** The lines as the capabilities take them: the form's own tax rows go back as they came. */
function linesOf(form: BillFormValues) {
  const lines = toDocumentLines(form.lines);
  const recorded = form.amountsMode === "recorded";
  return lines.map((line, i) => {
    const { netAmount, vatAmount, vatBase, otherTaxes = [] } = form.lines[i];
    const rows = vatRowsOf(form.lines[i], line.taxes);
    const vat = !recorded
      ? rows
      : vatAmount === undefined
        ? []
        : rows.map((t) => ({
            ...t,
            amount: vatAmount,
            baseAmount: vatBase ?? netAmount,
          }));
    const whole = i === 0 ? (form.documentTaxes ?? []) : [];
    return {
      ...line,
      ...(recorded && { netAmount }),
      taxes: [...vat, ...otherTaxes, ...whole],
    };
  });
}

/**
 * What a computed bill's taxes beside VAT do to its total: the tax withheld,
 * the fees added and what is left to pay. Null when it has none, or while a
 * line cannot be computed.
 */
export function otherTaxFigures(form: BillFormValues) {
  const lines = linesOf(form);
  if (!lines.some((l) => l.taxes.some((t) => t.taxType !== "vat"))) return null;
  try {
    const content = contentOf("computed", lines as never) as unknown as {
      lines: { quantity: string; unitPrice: string; taxes: [] }[];
      documentTaxes?: [];
    };
    const { totals } = computeDocument({
      currency: form.currencyCode,
      pricesIncludeTax: form.pricesIncludeTax,
      lines: content.lines.map((l, i) => ({ ...l, position: i + 1 })),
      documentTaxes: content.documentTaxes,
    });
    return {
      withheld: totals.withholdingTotal,
      fees: totals.otherTaxTotal,
      payable: totals.payableTotal,
    };
  } catch {
    return null;
  }
}

/**
 * What the lines of a recorded bill add up to; an amount still being typed, or
 * wrong, counts as nothing.
 */
export function recordedTotal(form: BillFormValues): string {
  const amount = (v: unknown) =>
    typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0";
  const rows = linesOf(form).map((l, i) => ({
    position: i + 1,
    netAmount: amount(l.netAmount),
    taxes: l.taxes.map((t) => ({
      taxType: t.taxType,
      categoryCode: t.categoryCode,
      rate: t.rate,
      baseAmount: amount("baseAmount" in t ? t.baseAmount : null),
      amount: amount("amount" in t ? t.amount : null),
    })),
  }));
  return totalsFromRows(rows as never).payableTotal;
}

/** Half of the last digit a unit price shows; a price shows two decimals at least. */
const priceRounding = (unitPrice: string) =>
  new Money(10)
    .pow(-Math.max(2, unitPrice.split(".")[1]?.length ?? 0))
    .times("0.5");

/**
 * Whether the printed total is near enough to the typed amounts: 0.02, and for
 * each line its quantity times the rounding of its unit price, 1.00 in all.
 */
export function statedTotalFits(form: BillFormValues): boolean {
  if (form.amountsMode !== "recorded" || !form.totalAsPrinted) return true;
  const allowed = form.lines.reduce(
    (sum, l) => sum.plus(priceRounding(l.unitPrice).times(l.quantity)),
    new Money("0.02"),
  );
  const off = new Money(recordedTotal(form)).minus(form.totalAsPrinted).abs();
  return off.lte(allowed.gt(1) ? 1 : allowed);
}

type StoredTax = {
  taxType: string;
  categoryCode: string | null;
  rate: string | null;
  exemptionReasonCode: string | null;
  exemptionReasonText: string | null;
  baseAmount: string;
  amount: string;
};

/** A tax on the whole bill is stored as a share on each line; it is one row again. */
function wholeTaxes(rows: StoredTax[]) {
  const byKind = new Map<string, Omit<StoredTax, "baseAmount">>();
  for (const { baseAmount: _base, ...row } of rows) {
    const key = `${row.taxType}|${row.categoryCode}`;
    const sum = byKind.get(key);
    byKind.set(key, {
      ...row,
      amount: new Money(sum?.amount ?? 0).plus(row.amount).toFixed(2),
    });
  }
  return [...byKind.values()].map((t) => ({
    ...t,
    taxType: t.taxType as TaxType,
  }));
}

/** The amounts of a stored bill as the form holds them; `lines` are those of `get`. */
export function billFormAmounts(
  lines: {
    name: string;
    description: string | null;
    productId: string | null;
    unitCode: string | null;
    quantity: string;
    unitPrice: string;
    netAmount: string;
    taxes: StoredTax[];
  }[],
  amountsMode: string,
): Pick<BillFormValues, "amountsMode" | "documentTaxes" | "lines"> {
  const recorded = amountsMode === "recorded";
  // On a computed bill a fixed amount that is not VAT belongs to the whole bill.
  const isWhole = (t: { taxType: string; rate: string | null }) =>
    !recorded && t.taxType !== "vat" && t.rate === null;
  const documentTaxes = wholeTaxes(
    lines.flatMap((l) => l.taxes.filter(isWhole)),
  );
  return {
    amountsMode: recorded ? "recorded" : "computed",
    ...(documentTaxes.length > 0 && { documentTaxes }),
    lines: lines.map((line) => {
      const vat = line.taxes.find((t) => t.taxType === "vat");
      const others = line.taxes.filter((t) => t !== vat && !isWhole(t));
      return {
        productId: line.productId,
        name: line.name,
        description: line.description,
        quantity: new Money(line.quantity).toFixed(),
        unitPrice: new Money(line.unitPrice).toFixed(),
        unitCode: line.unitCode,
        ...shownVat(vat ?? null),
        storedVat: vat
          ? {
              categoryCode: vat.categoryCode,
              rate: vat.rate,
              exemptionReasonCode: vat.exemptionReasonCode,
              exemptionReasonText: vat.exemptionReasonText,
            }
          : null,
        ...(recorded && {
          netAmount: line.netAmount,
          ...(vat && { vatAmount: vat.amount }),
          ...(vat &&
            vat.baseAmount !== line.netAmount && { vatBase: vat.baseAmount }),
        }),
        ...(others.length > 0 && {
          otherTaxes: others.map(({ baseAmount, amount, ...t }) => ({
            ...t,
            taxType: t.taxType as TaxType,
            ...(recorded && { baseAmount, amount }),
          })),
        }),
      };
    }),
  };
}

const FORM_CATEGORY: Record<
  string,
  BillFormValues["lines"][number]["taxCategory"]
> = {
  S: "standard",
  Z: "zero_rated",
  AE: "reverse_charge",
  E: "exempt",
  G: "exempt",
  K: "exempt",
  O: "exempt",
};

const filled = <T extends object>(input: T) =>
  Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== null),
  ) as Partial<T>;

/** The input of `create_bill`; `baseCurrency` is the organisation's own currency. */
export function toBillInput(form: BillFormValues, baseCurrency: string) {
  return {
    ...filled(headerOf(form)),
    attemptId: form.attemptId,
    ...(form.amountsMode === "recorded" && { amountsMode: form.amountsMode }),
    ...(form.fileId && { fileId: form.fileId }),
    ...(form.exchangeRate &&
      form.currencyCode !== baseCurrency && {
        exchangeRate: form.exchangeRate,
      }),
    lines: linesOf(form),
  };
}

/**
 * The fields `update_bill` is sent: only those the person changed since the
 * form was `opened`, so stored cents and the payment stay as they are. Lines go
 * when a line or the tax mode changed. Null when nothing changed.
 */
export function toBillChanges(
  form: BillFormValues,
  opened: BillFormValues,
  baseCurrency: string,
) {
  const before = headerOf(opened);
  const changed = Object.fromEntries(
    Object.entries(headerOf(form)).filter(
      ([key, value]) => before[key as keyof typeof before] !== value,
    ),
  ) as Partial<ReturnType<typeof headerOf>>;
  const rate =
    form.currencyCode !== baseCurrency &&
    (form.exchangeRate !== opened.exchangeRate ||
      form.currencyCode !== opened.currencyCode ||
      // The rate shown is the one booked, also when a new date has the same.
      form.issueDate !== opened.issueDate)
      ? form.exchangeRate
      : undefined;
  const lines = linesOf(form);
  // A recorded bill's amounts are in its currency: they go with a new one.
  const linesChanged =
    (form.amountsMode === "recorded" &&
      form.currencyCode !== opened.currencyCode) ||
    form.pricesIncludeTax !== opened.pricesIncludeTax ||
    JSON.stringify(lines) !== JSON.stringify(linesOf(opened));
  const out = {
    ...changed,
    ...(rate && { exchangeRate: rate }),
    ...(linesChanged && { lines }),
  };
  return Object.keys(out).length > 0 ? out : null;
}
