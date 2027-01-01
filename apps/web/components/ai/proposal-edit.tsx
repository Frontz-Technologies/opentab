"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { formatDecimal, formatNumber, formatUnitPrice } from "@/lib/currency";
import { readMoneyText, SEPARATORS } from "@/lib/validation/money";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Btn } from "./proposal-reject";
import {
  CHOICES,
  FieldLabel,
  MONEY_FIELD,
  RATE_FIELD,
  UNIT_PRICE_FIELD,
} from "./proposal-fields";
import type { Prim } from "./proposal-model";

const NOTE_FIELD = /notes?$|description|memo|comment/i;
/** What a person does not type: ids, and the type and category of a line's tax. */
const NOT_EDITED =
  /(^|\.)(id|contactId|productId|categoryId|fileId|taxType|taxes\.\d+\.categoryCode)$/;
const QUANTITY_FIELD = /quantity$/i;
/** A number as typed: one run of digits or groups of three, then at most one decimal part. "1.2.3" is none. */
const NUMBER_TEXT = /^-?(\d+|\d{1,3}([.,'\s\u00A0\u202F]\d{3})+)([.,]\d+)?$/;

/** The same value: numbers by number ("13" and "13.00"), anything else by text. */
function sameValue(a: Prim, b: Prim) {
  const num = (v: Prim) =>
    typeof v === "number" || (typeof v === "string" && v.trim() !== "")
      ? Number(v)
      : NaN;
  return Number.isNaN(num(a)) || Number.isNaN(num(b))
    ? String(a ?? "") === String(b ?? "")
    : num(a) === num(b);
}

/** Edits the proposed fields only; the record and the action stay fixed. */
export function ProposalEdit({
  fields,
  before,
  busy,
  onSave,
  onCancel,
}: {
  fields: Record<string, Prim>;
  /** The stored value of each field in the change, to tell an edit back to it. */
  before: Record<string, Prim>;
  busy: boolean;
  onSave: (input: Record<string, Prim>) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("ai.proposal");
  const words = useTranslations();
  const nf = useNumberFormat();
  const formId = useId();
  const first = useRef<HTMLElement | null>(null);
  const [problem, setProblem] = useState<{ text: string; field?: string }>();
  // A yes/no field stays as proposed: reject and ask again to change it.
  const keys = Object.keys(fields).filter(
    (k) => !NOT_EDITED.test(k) && typeof fields[k] !== "boolean",
  );
  const hasYesNo = Object.values(fields).some((v) => typeof v === "boolean");
  const isNumber = (k: string) =>
    MONEY_FIELD.test(k) ||
    RATE_FIELD.test(k) ||
    QUANTITY_FIELD.test(k) ||
    typeof fields[k] === "number";
  const shown = (k: string) => {
    const v = fields[k];
    const n = Number(v);
    const numeric = v !== null && String(v).trim() !== "" && Number.isFinite(n);
    if (numeric && UNIT_PRICE_FIELD.test(k)) return formatUnitPrice(n, nf);
    if (numeric && MONEY_FIELD.test(k)) return formatNumber(n, nf);
    if (numeric && (RATE_FIELD.test(k) || QUANTITY_FIELD.test(k)))
      return formatDecimal(n, nf);
    return String(v ?? "");
  };
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(keys.map((k) => [k, shown(k)])),
  );
  useEffect(() => first.current?.focus(), []);

  /** The value to send for a field, or null when typed text is no number. Untouched stays as it came. */
  function parsed(k: string): { value: Prim } | null {
    const text = draft[k];
    const was = fields[k];
    if (text === shown(k)) return { value: was };
    if (!isNumber(k)) return { value: text };
    if (RATE_FIELD.test(k) && text.trim() === "") return { value: null };
    if (!NUMBER_TEXT.test(text.trim())) return null;
    const plain = readMoneyText(
      text,
      nf,
      RATE_FIELD.test(k) || QUANTITY_FIELD.test(k) ? "number" : "amount",
    ).replace(SEPARATORS[nf].decimal, ".");
    const n = Number(plain);
    if (!Number.isFinite(n)) return null;
    return { value: typeof was === "number" ? n : plain };
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const out: Record<string, Prim> = { ...fields };
    for (const k of keys) {
      const p = parsed(k);
      if (!p) return setProblem({ text: "editNotNumber", field: k });
      out[k] = p.value;
    }
    // A field the change does not list is already stored as proposed.
    const same = keys.every((k) =>
      sameValue(out[k], Object.hasOwn(before, k) ? before[k] : fields[k]),
    );
    if (same) return setProblem({ text: "editNothing" });
    setProblem(undefined);
    onSave(out);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3"
      aria-label={t("editTitle")}
    >
      {keys.map((k, i) => {
        const id = `${formId}-${k}`;
        const value = fields[k];
        const options = Object.hasOwn(CHOICES, k) ? CHOICES[k] : null;
        const long =
          (typeof value === "string" || value === null) &&
          (NOTE_FIELD.test(k) || String(value ?? "").includes("\n"));
        const common = {
          id,
          value: draft[k],
          ref: i === 0 ? (first as never) : undefined,
          onChange: (e: { target: { value: string } }) =>
            setDraft({ ...draft, [k]: e.target.value }),
        };
        return (
          <div key={k} className="space-y-1 text-sm">
            <label htmlFor={id} className="font-medium text-on-surface">
              <FieldLabel field={k} />
            </label>
            {options ? (
              <Select
                value={draft[k]}
                onValueChange={(v) => setDraft({ ...draft, [k]: v })}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(
                    [
                      ...Object.entries(options),
                      ...(draft[k] in options ? [] : [[draft[k], null]]),
                    ] as [string, string | null][]
                  ).map(([v, label]) => (
                    <SelectItem key={v} value={v}>
                      {label ? words(label as "contacts.type") : v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : long ? (
              <Textarea {...common} dir="auto" />
            ) : (
              <Input {...common} dir="auto" />
            )}
          </div>
        );
      })}
      {hasYesNo && (
        <p className="text-xs text-on-surface-variant">{t("editYesNo")}</p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-tertiary">
          {t(problem.text as "editNothing")}
          {problem.field && (
            <>
              {" ("}
              <FieldLabel field={problem.field} />
              {")"}
            </>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Btn k="saveEdit" type="submit" disabled={busy} />
        <Btn k="cancel" variant="ghost" disabled={busy} onClick={onCancel} />
      </div>
    </form>
  );
}
