"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { formatDecimal, formatNumber } from "@/lib/currency";
import type { NumberFormat } from "@/lib/validation/money";
import type { Prim } from "./proposal-model";

/** Keys with a label in `ai.proposal.fields`. Any other key shows its own name. */
export const LABELLED_FIELDS = [
  "type",
  "classification",
  "company",
  "firstName",
  "lastName",
  "displayName",
  "email",
  "phone",
  "vatNumber",
  "vatValidated",
  "countryCode",
  "taxOffice",
  "arGemi",
  "addressLine1",
  "addressLine2",
  "city",
  "postalCode",
  "region",
  "defaultCurrency",
  "defaultLanguage",
  "defaultPaymentTerms",
  "notes",
  "name",
  "description",
  "unitPrice",
  "unit",
  "taxCategory",
  "vatRate",
  "active",
] as const;

const ENUM_VALUES = [
  "client",
  "supplier",
  "both",
  "individual",
  "business",
  "government",
];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Characters that do not show: controls, format and direction marks, odd spaces. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}­](?<! )/gu;

export type DateFormat = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";

/** Text with every invisible or right-to-left character shown as its code point. */
export function showInvisible(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(HIDDEN)) {
    const at = m.index ?? 0;
    const code = (m[0].codePointAt(0) ?? 0)
      .toString(16)
      .toUpperCase()
      .padStart(4, "0");
    out.push(text.slice(last, at));
    out.push(
      <span
        key={at}
        className="mx-0.5 rounded bg-warning/20 px-1 font-mono text-xs text-warning"
      >
        {`U+${code}`}
      </span>,
    );
    last = at + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function dateText(v: string, format: DateFormat) {
  const m = ISO_DATE.exec(v);
  if (!m) return null;
  const [, y, mo, d] = m;
  return format === "YYYY-MM-DD"
    ? v
    : format === "MM/DD/YYYY"
      ? `${mo}/${d}/${y}`
      : `${d}/${mo}/${y}`;
}

type Ctx = { numberFormat: NumberFormat; dateFormat: DateFormat };

/** A value in the user's own format; text sits in quotes, so it cannot pass for the card's words. */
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
  if (value === null || value === "") {
    return <em className="text-on-surface-variant">{t("empty")}</em>;
  }
  if (typeof value === "boolean") return <>{value ? t("yes") : t("no")}</>;
  if (typeof value === "number") {
    return <>{formatDecimal(value, ctx.numberFormat)}</>;
  }
  const n = Number(value);
  if (field === "unitPrice" && value.trim() !== "" && Number.isFinite(n)) {
    return <>{formatNumber(n, ctx.numberFormat)}</>;
  }
  if (field === "vatRate" && value.trim() !== "" && Number.isFinite(n)) {
    return <>{t("percent", { value: formatDecimal(n, ctx.numberFormat) })}</>;
  }
  if (
    ENUM_VALUES.includes(value) &&
    (field === "type" || field === "classification")
  ) {
    return <>{t(`values.${value as "client"}`)}</>;
  }
  const date = dateText(value, ctx.dateFormat);
  return (
    <span className="break-words rounded bg-surface-container-highest px-1.5 py-0.5 text-on-surface">
      {"“"}
      <bdi>{showInvisible(date ?? value)}</bdi>
      {"”"}
    </span>
  );
}

/** The label of a field; an unknown key shows its own name, never nothing. */
export function FieldLabel({ field }: { field: string }) {
  const t = useTranslations("ai.proposal");
  if ((LABELLED_FIELDS as readonly string[]).includes(field)) {
    return <>{t(`fields.${field as "city"}`)}</>;
  }
  return (
    <code className="font-mono text-xs" title={t("unlabelled")}>
      <bdi>{showInvisible(field)}</bdi>
    </code>
  );
}

/** Every field of the diff, old and new. */
export function ProposalFields({
  diff,
  edited,
  ctx,
}: {
  diff: Record<string, { before: Prim; after: Prim }>;
  edited: string[];
  ctx: Ctx;
}) {
  const t = useTranslations("ai.proposal");
  const keys = Object.keys(diff);
  if (keys.length === 0) {
    return (
      <p className="mt-3 text-sm text-on-surface-variant">{t("noChanges")}</p>
    );
  }
  return (
    <dl className="mt-3 space-y-3 text-sm">
      {keys.map((key) => (
        <div key={key} className="rounded-lg bg-surface-container-low p-3">
          <dt className="font-medium text-on-surface">
            <FieldLabel field={key} />
            {edited.includes(key) ? (
              <span className="ms-2 text-xs text-primary">
                {t("editedMark")}
              </span>
            ) : null}
          </dt>
          <dd className="mt-1 text-on-surface-variant">
            <span className="block">
              <span className="me-1 text-xs uppercase tracking-wide">
                {t("before")}
              </span>
              <ProposalValue field={key} value={diff[key].before} ctx={ctx} />
            </span>
            <span className="mt-1 block">
              <span className="me-1 text-xs uppercase tracking-wide text-primary">
                {t("after")}
              </span>
              <ProposalValue field={key} value={diff[key].after} ctx={ctx} />
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
