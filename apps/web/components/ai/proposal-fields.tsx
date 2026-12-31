"use client";

import { useTranslations } from "next-intl";
import { formatDecimal, formatNumber, formatRate } from "@/lib/currency";
import type { NumberFormat } from "@/lib/validation/money";
import type { Prim } from "./proposal-model";
import { composed } from "./proposal-words";

/** Controls, format marks, spaces other than " ", characters shown as nothing, and the blank braille cell. */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800](?<![ \n])/gu;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CHIP = "mx-0.5 rounded bg-warning/20 px-1 font-mono text-xs text-warning";

export type DateFormat = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";
export type Ctx = { numberFormat: NumberFormat; dateFormat: DateFormat };

/** Text with every invisible or right-to-left character shown as its code point. */
function showInvisible(text: string) {
  const code = (c: string) =>
    (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
  const clean = text.replace(/\r\n?/g, "\n");
  const parts = clean.split(HIDDEN);
  const marks = clean.match(HIDDEN) ?? [];
  return parts.map((part, i) => (
    <span key={i}>
      {part}
      {marks[i] ? <span className={CHIP}>{`U+${code(marks[i])}`}</span> : null}
    </span>
  ));
}

const DATE_FIELD = /(^|[a-z])Date$|^date$|^paidOn$/;
export const MONEY_FIELD = /(price|amount|total|balance|fee|cost|credited)$/i;
export const RATE_FIELD = /rate$/i;

function formattedDate(v: string, format: DateFormat) {
  const m = DATE.exec(v);
  if (!m) return null;
  const [, y, mo, d] = m;
  return format === "YYYY-MM-DD"
    ? v
    : format === "MM/DD/YYYY"
      ? `${mo}/${d}/${y}`
      : `${d}/${mo}/${y}`;
}

/** The user's own format for money, rates and numbers, and for date fields only. */
export function formatted(field: string, v: string | number, ctx: Ctx) {
  if (typeof v === "number") return formatDecimal(v, ctx.numberFormat);
  const n = Number(v);
  const numeric = v.trim() !== "" && Number.isFinite(n);
  if (numeric && MONEY_FIELD.test(field))
    return formatNumber(n, ctx.numberFormat);
  if (numeric && RATE_FIELD.test(field)) return formatRate(v, ctx.numberFormat);
  if (numeric && /quantity$/i.test(field))
    return formatDecimal(n, ctx.numberFormat);
  return DATE_FIELD.test(field) ? formattedDate(v, ctx.dateFormat) : null;
}

/** Stored values of the fields with a fixed set, and the words the app's own screens use for them. */
export const CHOICES: Record<string, Record<string, string>> = {
  type: {
    client: "contacts.typeClient",
    supplier: "contacts.typeSupplier",
    both: "contacts.typeBoth",
  },
  classification: {
    individual: "contacts.classificationIndividual",
    business: "contacts.classificationBusiness",
    government: "contacts.classificationGovernment",
  },
  unit: {
    item: "products.unitItem",
    hour: "products.unitHour",
    day: "products.unitDay",
    service: "products.unitService",
    kg: "products.unitKg",
    unit: "products.unitUnit",
  },
  kind: {
    bill: "ai.proposal.values.bill",
    supplier_credit: "ai.proposal.values.supplierCredit",
  },
  status: { booked: "ai.proposal.values.booked" },
  paymentState: {
    paid: "ai.proposal.values.paid",
    unpaid: "ai.proposal.values.unpaid",
  },
  "payment.state": {
    active: "ai.proposal.values.active",
    void: "ai.proposal.values.void",
  },
  "payment.direction": {
    in: "ai.proposal.values.in",
    out: "ai.proposal.values.out",
  },
  amountsMode: {
    computed: "ai.proposal.values.computed",
    recorded: "ai.proposal.values.recorded",
  },
  taxCategory: {
    standard: "products.taxStandard",
    reduced: "products.taxReduced",
    super_reduced: "products.taxSuperReduced",
    zero_rated: "products.taxZeroRated",
    exempt: "products.taxExempt",
    reverse_charge: "products.taxReverseCharge",
  },
};

/** A value; text sits in quotes, so it cannot pass for the card's own words. */
export function ProposalValue({
  field,
  value,
  ctx,
}: {
  field: string;
  value: Prim;
  ctx: Ctx;
}) {
  const t = useTranslations("ai.proposal");
  const words = useTranslations();
  if (value === null || value === "")
    return <em className="text-on-surface-variant">{t("empty")}</em>;
  if (typeof value === "boolean") return <>{value ? t("yes") : t("no")}</>;
  const choices = Object.hasOwn(CHOICES, field) ? CHOICES[field] : {};
  const word = Object.hasOwn(choices, String(value))
    ? choices[String(value)]
    : null;
  const parts =
    typeof value === "string"
      ? composed(field, value, t as never, ctx.numberFormat, (on) =>
          String(formattedDate(on, ctx.dateFormat)),
        )
      : null;
  const text = word
    ? words(word as "contacts.type")
    : (parts ?? formatted(field, value, ctx) ?? value);
  return (
    <span className="whitespace-pre-wrap break-words rounded bg-surface-container-highest px-1.5 py-0.5 text-on-surface">
      {"“"}
      <bdi>{showInvisible(String(text))}</bdi>
      {"”"}
    </span>
  );
}

/** The label of a field; an unknown key shows its own name, never nothing. */
export function FieldLabel({ field }: { field: string }) {
  const t = useTranslations("ai.proposal");
  const known = (key: string) => t.has(`fields.${key}`);
  const nth = (index: string) => Number(index) + 1;
  const line = /^lines\.(\d+)\.([A-Za-z]+)$/.exec(field);
  if (line && known(line[2])) {
    const name = t(`fields.${line[2] as "city"}`);
    return <>{t("lineField", { line: nth(line[1]), field: name })}</>;
  }
  const item = /^(payments|links)\.(\d+)$/.exec(field);
  if (item) {
    const key = `${item[1] as "payments" | "links"}Item` as const;
    return <>{t(key, { number: nth(item[2]) })}</>;
  }
  // Only plain words are looked up: a key with dots would walk the messages.
  if (/^[A-Za-z]+$/.test(field) && known(field))
    return <>{t(`fields.${field as "city"}`)}</>;
  return (
    <code className="font-mono text-xs" title={t("unlabelled")}>
      <bdi>{showInvisible(field)}</bdi>
    </code>
  );
}

/** Every field of the diff, old and new. */
export function ProposalFields({
  diff,
  ctx,
  decided,
}: {
  diff: Record<string, { before: Prim; after: Prim }>;
  ctx: Ctx;
  /** Once decided the sides read Before and After, not Now and New. */
  decided: boolean;
}) {
  const t = useTranslations("ai.proposal");
  const keys = Object.keys(diff);
  if (!keys.length)
    return (
      <p className="mt-3 text-sm text-on-surface-variant">
        {t(decided ? "noChanges" : "noChangesOpen")}
      </p>
    );
  const side = (key: string, k: "before" | "after") => (
    <span className="block">
      <span className="me-1 text-xs uppercase tracking-wide">
        {t(decided ? (`${k}Decided` as const) : k)}
      </span>
      <ProposalValue field={key} value={diff[key][k]} ctx={ctx} />
    </span>
  );
  return (
    <dl className="mt-3 space-y-3 text-sm">
      {keys.map((key) => (
        <div key={key} className="rounded-lg bg-surface-container-low p-3">
          <dt className="font-medium text-on-surface">
            <FieldLabel field={key} />
          </dt>
          <dd className="mt-1 space-y-1 text-on-surface-variant">
            {side(key, "before")}
            {side(key, "after")}
          </dd>
        </div>
      ))}
    </dl>
  );
}
