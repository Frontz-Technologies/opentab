"use client";

import { useTranslations } from "next-intl";
import { CARD } from "@/components/documents/sale-detail-parts";
import type { LineItem } from "@/components/invoicing/line-items-builder";
import { Input } from "@/components/ui/input";
import type { BillFields, StatedAmounts } from "./form-values";

interface Props {
  fields: BillFields;
  patch: (change: Partial<BillFields>) => void;
  /** `<line id>.<field>` of the wrong values, after a save attempt. */
  errors: Set<string>;
}

/** A plain number: Greek and Spanish keyboards type a decimal comma. */
const decimal = (value: string) => value.replace(",", ".");

function Field({
  id,
  label,
  value,
  invalid,
  numeric,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  invalid: boolean;
  numeric?: boolean;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("expenses");
  return (
    <div className="min-w-0">
      <label
        htmlFor={id}
        className="block text-xs font-label text-on-surface/60 mb-1"
      >
        {label}
      </label>
      <Input
        id={id}
        value={value}
        inputMode={numeric ? "decimal" : "text"}
        maxLength={numeric ? 20 : 255}
        aria-invalid={invalid ? "true" : undefined}
        data-invalid={invalid ? "" : undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(e) =>
          onChange(numeric ? decimal(e.target.value) : e.target.value)
        }
      />
      {invalid && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-error">
          {t("checkValue")}
        </p>
      )}
    </div>
  );
}

function Line({ item, fields, patch, errors }: Props & { item: LineItem }) {
  const t = useTranslations("expenses");
  const stated = fields.amounts[item.id];

  const field = (name: keyof LineItem, label: string, numeric = true) => (
    <Field
      id={`${item.id}-${name}`}
      label={label}
      numeric={numeric}
      value={item[name] as string}
      invalid={errors.has(`${item.id}.${name}`)}
      onChange={(value) =>
        patch({
          items: fields.items.map((i) =>
            i.id === item.id ? { ...i, [name]: value } : i,
          ),
        })
      }
    />
  );
  const amount = (name: keyof StatedAmounts, label: string) => (
    <Field
      id={`${item.id}-${name}`}
      label={label}
      numeric
      value={stated?.[name] ?? ""}
      invalid={errors.has(`${item.id}.${name}`)}
      onChange={(value) =>
        patch({
          amounts: {
            ...fields.amounts,
            [item.id]: { ...stated, [name]: value },
          },
        })
      }
    />
  );

  return (
    <li className="grid grid-cols-2 gap-3 lg:grid-cols-6">
      <div className="col-span-2 lg:col-span-1">
        {field("name", t("itemName"), false)}
      </div>
      {field("quantity", t("quantity"))}
      {field("unitPrice", t("unitPrice"))}
      {field("taxRate", t("taxRate"))}
      {amount("netAmount", t("netAmount"))}
      {amount("vatAmount", t("taxAmount"))}
    </li>
  );
}

/**
 * The lines of an expense whose amounts are the document's own: the person
 * corrects what was read, nothing is computed again.
 */
export function RecordedLinesCard(props: Props) {
  const { fields, patch, errors } = props;
  const t = useTranslations("expenses");
  return (
    <div className={`${CARD} space-y-4`}>
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("lineItems")}
      </h2>
      <p className="text-xs text-on-surface-variant">{t("recordedHint")}</p>
      <ul className="space-y-4">
        {fields.items.map((item) => (
          <Line key={item.id} item={item} {...props} />
        ))}
      </ul>
      <div className="sm:max-w-xs">
        <Field
          id="total-as-printed"
          label={t("totalAsPrinted")}
          numeric
          value={fields.totalAsPrinted}
          invalid={errors.has("totalAsPrinted")}
          onChange={(totalAsPrinted) => patch({ totalAsPrinted })}
        />
      </div>
    </div>
  );
}
