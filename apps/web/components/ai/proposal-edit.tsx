"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { formatDecimal, formatNumber } from "@/lib/currency";
import { readMoneyText, SEPARATORS } from "@/lib/validation/money";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Btn } from "./proposal-reject";
import { FieldLabel, MONEY_FIELD, RATE_FIELD } from "./proposal-fields";
import type { Prim } from "./proposal-model";

const NOTE_FIELD = /notes?$|description|memo|comment/i;

/** Edits the proposed fields only; the record and the action stay fixed. */
export function ProposalEdit({
  fields,
  busy,
  onSave,
  onCancel,
}: {
  fields: Record<string, Prim>;
  busy: boolean;
  onSave: (input: Record<string, Prim>) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("ai.proposal");
  const nf = useNumberFormat();
  const formId = useId();
  const first = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  // A yes/no field stays as proposed: reject and ask again to change it.
  const keys = Object.keys(fields).filter(
    (k) => k !== "id" && typeof fields[k] !== "boolean",
  );
  const hasYesNo = Object.values(fields).some((v) => typeof v === "boolean");
  const shown = (k: string) => {
    const v = fields[k];
    const n = Number(v);
    const numeric = v !== null && String(v).trim() !== "" && Number.isFinite(n);
    if (numeric && MONEY_FIELD.test(k)) return formatNumber(n, nf);
    if (numeric && RATE_FIELD.test(k)) return formatDecimal(n, nf);
    return String(v ?? "");
  };
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(keys.map((k) => [k, shown(k)])),
  );
  useEffect(() => first.current?.focus(), []);

  /** The value to send for a field: untouched stays as it was, an amount is read in the user's format. */
  function parsed(k: string): Prim {
    const text = draft[k];
    const was = fields[k];
    if (text === shown(k)) return was;
    const money = MONEY_FIELD.test(k) || RATE_FIELD.test(k);
    const plain = money
      ? readMoneyText(text, nf, MONEY_FIELD.test(k) ? 2 : 4).replace(
          SEPARATORS[nf].decimal,
          ".",
        )
      : text;
    const n = Number(plain);
    const numeric = plain.trim() !== "" && Number.isFinite(n);
    if (typeof was === "number") return numeric ? n : text;
    return money && numeric ? plain : text;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({
      ...fields,
      ...Object.fromEntries(keys.map((k) => [k, parsed(k)])),
    });
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3"
      aria-label={t("editTitle")}
    >
      {keys.map((k, i) => {
        const id = `${formId}-${k}`;
        const long =
          typeof fields[k] === "string" &&
          (NOTE_FIELD.test(k) || String(fields[k]).includes("\n"));
        const Control = long ? Textarea : Input;
        return (
          <div key={k} className="space-y-1 text-sm">
            <label htmlFor={id} className="font-medium text-on-surface">
              <FieldLabel field={k} />
            </label>
            <Control
              id={id}
              dir="auto"
              value={draft[k]}
              ref={i === 0 ? (first as never) : undefined}
              onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
            />
          </div>
        );
      })}
      {hasYesNo && (
        <p className="text-xs text-on-surface-variant">{t("editYesNo")}</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Btn k="saveEdit" type="submit" disabled={busy} />
        <Btn k="cancel" variant="ghost" disabled={busy} onClick={onCancel} />
      </div>
    </form>
  );
}
