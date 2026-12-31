"use client";

import { Fragment, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { formatMoney, isSupportedCurrency } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";
import { showInvisible } from "./show-invisible";

/** What each tool's input holds besides its lines: the key, and the message. */
const FIELDS = {
  createDraftInvoice: [
    ["issueDate", "issueDate", "date"],
    ["dueDate", "dueDate", "date"],
    ["notes", "notes", "value"],
    ["terms", "terms", "value"],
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
} as const;
const LINE_KEYS = ["name", "description", "quantity", "unitPrice", "taxRate"];
export const SHOWN_LINE_KEYS = {
  createDraftInvoice: [...LINE_KEYS, "unit"],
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

/** A value of the line; `asSent` when it could not be formatted. */
type Shown = { text: string; asSent: boolean };

/** A number as stored, in the user's separators; anything else as sent. */
function plain(value: unknown, numberFormat: NumberFormat): Shown {
  const text = asText(value);
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n)
    ? {
        text: localizeSeparators(plainNumber.format(n), numberFormat),
        asSent: false,
      }
    : { text, asSent: true };
}

/** A price in its currency when both are fine, else as sent with the code. */
function price(
  value: unknown,
  currency: string,
  numberFormat: NumberFormat,
): Shown {
  const text = asText(value);
  const n = Number(text);
  return text.trim() !== "" &&
    Number.isFinite(n) &&
    isSupportedCurrency(currency)
    ? { text: formatMoney(n, currency, { numberFormat }), asSent: false }
    : {
        text: `${plain(value, numberFormat).text} ${currency}`.trim(),
        asSent: true,
      };
}

/** A formatted value as it is, its own spaces included; a sent one marked. */
const shown = (value: Shown) =>
  function ShownValue(chunks: ReactNode) {
    return value.asSent ? <Seen>{chunks}</Seen> : <>{chunks}</>;
  };

/** Typed text in its own direction, with every invisible character marked. */
export function Seen({ children }: { children: ReactNode }) {
  return (
    <bdi>
      {typeof children === "string"
        ? showInvisible(children)
        : [children]
            .flat()
            .map((c, i) =>
              typeof c === "string" ? (
                <Fragment key={i}>{showInvisible(c)}</Fragment>
              ) : (
                c
              ),
            )}
    </bdi>
  );
}

function DraftLine({ line, currency }: { line: Rec; currency: string }) {
  const t = useTranslations("ai.approval");
  const numberFormat = useNumberFormat();
  const unit = asText(line.unit);
  const quantity = plain(line.quantity, numberFormat);
  const unitPrice = price(line.unitPrice, currency, numberFormat);
  const rate = plain(line.taxRate, numberFormat);
  const description = asText(line.description);
  return (
    <li>
      {t.rich("line", {
        name: asText(line.name),
        quantity: quantity.text,
        unit,
        price: unitPrice.text,
        rate: rate.text,
        n: (chunks) => <Seen>{chunks}</Seen>,
        q: shown(quantity),
        u: (chunks) =>
          unit ? (
            <>
              {" "}
              <Seen>{chunks}</Seen>
            </>
          ) : null,
        p: shown(unitPrice),
        r: shown(rate),
      })}
      {description ? (
        <bdi className="block text-xs text-on-surface/60">
          {showInvisible(description)}
        </bdi>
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
  const data = asRec(input);
  const fields: Fields | [] =
    toolName in FIELDS ? FIELDS[toolName as keyof typeof FIELDS] : [];
  const lines = (Array.isArray(data.items) ? data.items : []).map(asRec);
  const currency = asText(data.currencyCode) || "EUR";

  const rows: ReactNode[] = [];
  for (const [key, message, param] of fields) {
    const value = asText(data[key]);
    if (!value) continue;
    rows.push(
      param === "date"
        ? showInvisible(t(message, { date: value }))
        : t.rich(message, { value, n: (chunks) => <Seen>{chunks}</Seen> }),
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
          aria-label={t("linesLabel")}
          className="mt-2 space-y-1 text-sm text-on-surface/70"
        >
          {lines.map((line, index) => (
            <DraftLine key={index} line={line} currency={currency} />
          ))}
        </ul>
      ) : null}
    </>
  );
}
