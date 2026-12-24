"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatMoney, isSupportedCurrency } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";

/** Lines shown before the button; the rest stay reachable behind it. */
const SHOWN_LINES = 5;

/** What each tool's input holds besides its lines: the key, and the message. */
const FIELDS = {
  createDraftInvoice: [
    ["issueDate", "issueDate", "date"],
    ["dueDate", "dueDate", "date"],
    ["notes", "notes", "value"],
    ["terms", "terms", "value"],
  ],
  createDraftExpense: [
    ["expenseDate", "expenseDate", "date"],
    ["paymentDate", "paymentDate", "date"],
    ["supplierInvoiceNumber", "supplierInvoiceNumber", "value"],
    ["description", "description", "value"],
    ["notes", "notes", "value"],
  ],
} as const;

/**
 * Every input key of each tool the card shows: these lists, the contact lines
 * of the card and the line keys below. A test compares them with the tool's
 * schema, so a field added to a tool cannot be saved without being shown.
 */
const KEYS_SHOWN_ELSEWHERE = ["currencyCode", "usesInclusiveTax", "items"];
export const SHOWN_INPUT_KEYS = {
  createDraftInvoice: [
    ...FIELDS.createDraftInvoice.map(([key]) => key),
    ...KEYS_SHOWN_ELSEWHERE,
    "contactId",
  ],
  createDraftExpense: [
    ...FIELDS.createDraftExpense.map(([key]) => key),
    ...KEYS_SHOWN_ELSEWHERE,
    "contactId",
    "contactName",
    "contactVatNumber",
  ],
} as const;
const LINE_KEYS = ["name", "description", "quantity", "unitPrice", "taxRate"];
export const SHOWN_LINE_KEYS = {
  createDraftInvoice: [...LINE_KEYS, "unit"],
  createDraftExpense: LINE_KEYS,
} as const;

type Fields = (typeof FIELDS)[keyof typeof FIELDS];
type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec =>
  typeof v === "object" && v !== null ? (v as Rec) : {};
const asText = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";

const plainNumber = new Intl.NumberFormat("en", {
  maximumFractionDigits: 4,
  useGrouping: false,
});

/** A number as stored, in the user's separators; anything else as sent. */
function plain(value: unknown, numberFormat: NumberFormat): string {
  const text = asText(value);
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n)
    ? localizeSeparators(plainNumber.format(n), numberFormat)
    : text;
}

/** A price in its currency when both are fine, else as sent with the code. */
function price(value: unknown, currency: string, numberFormat: NumberFormat) {
  const text = asText(value);
  const n = Number(text);
  return text.trim() !== "" &&
    Number.isFinite(n) &&
    isSupportedCurrency(currency)
    ? formatMoney(n, currency, { numberFormat })
    : `${plain(value, numberFormat)} ${currency}`.trim();
}

function DraftLine({ line, currency }: { line: Rec; currency: string }) {
  const t = useTranslations("ai.approval");
  const numberFormat = useNumberFormat();
  const unit = asText(line.unit);
  const quantity = plain(line.quantity, numberFormat);
  const description = asText(line.description);
  return (
    <li>
      {t.rich("line", {
        name: asText(line.name),
        quantity: unit ? `${quantity} ${unit}` : quantity,
        price: price(line.unitPrice, currency, numberFormat),
        rate: plain(line.taxRate, numberFormat),
        n: (chunks) => <bdi>{chunks}</bdi>,
      })}
      {description ? (
        <bdi className="block text-xs text-on-surface/60">{description}</bdi>
      ) : null}
    </li>
  );
}

/**
 * What the draft tool was called with, as stored: the lines with their
 * quantity, price and VAT rate, the dates and the free text. Plain values, no
 * calculation. Takes the tool input, so another card can show the same list.
 */
export function DraftInputList({
  toolName,
  input,
}: {
  toolName: string;
  input: unknown;
}) {
  const t = useTranslations("ai.approval");
  const listId = useId();
  const [all, setAll] = useState(false);
  const data = asRec(input);
  const fields: Fields | [] =
    toolName in FIELDS ? FIELDS[toolName as keyof typeof FIELDS] : [];
  const lines = (Array.isArray(data.items) ? data.items : []).map(asRec);
  const currency = asText(data.currencyCode) || "EUR";
  const hidden = Math.max(0, lines.length - SHOWN_LINES);

  const rows: ReactNode[] = [];
  for (const [key, message, param] of fields) {
    const value = asText(data[key]);
    if (!value) continue;
    rows.push(
      param === "date"
        ? t(message, { date: value })
        : t.rich(message, { value, n: (chunks) => <bdi>{chunks}</bdi> }),
    );
  }
  if (lines.length > 0) {
    rows.push(
      t(data.usesInclusiveTax === true ? "pricesInclude" : "pricesExclude"),
    );
  }

  return (
    <>
      <ul className="mt-3 space-y-1 text-sm text-on-surface/70">
        {rows.map((row, index) => (
          <li key={index}>{row}</li>
        ))}
      </ul>
      {lines.length > 0 ? (
        <ul
          id={listId}
          aria-label={t("linesLabel")}
          className="mt-2 space-y-1 text-sm text-on-surface/70"
        >
          {(all ? lines : lines.slice(0, SHOWN_LINES)).map((line, index) => (
            <DraftLine key={index} line={line} currency={currency} />
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll((v) => !v)}
        >
          {all
            ? t("showFirstLines", { count: SHOWN_LINES })
            : t("showMoreLines", { count: hidden })}
        </Button>
      ) : null}
    </>
  );
}
