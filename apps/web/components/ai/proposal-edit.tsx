"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  localizeSeparators,
  readMoneyText,
  type NumberFormat,
} from "@/lib/validation/money";
import { FieldLabel } from "./proposal-fields";
import type { Prim } from "./proposal-model";

const isMoney = (key: string) => key === "unitPrice";

const shown = (key: string, v: Prim, f: NumberFormat) =>
  v === null ? "" : isMoney(key) ? localizeSeparators(String(v), f) : String(v);

/** The value to send back: the type of the proposed value is kept. */
function parsed(key: string, text: string, was: Prim, f: NumberFormat): Prim {
  if (was === null && text === "") return null;
  if (isMoney(key)) return readMoneyText(text, f, 2);
  if (typeof was === "number") {
    const n = Number(text);
    return text.trim() !== "" && Number.isFinite(n) ? n : text;
  }
  return text;
}

/** Edits the proposed fields only; the record and the action stay fixed. */
export function ProposalEdit({
  fields,
  numberFormat,
  busy,
  onSave,
  onCancel,
}: {
  fields: Record<string, Prim>;
  numberFormat: NumberFormat;
  busy: boolean;
  onSave: (input: Record<string, Prim>) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("ai.proposal");
  const formId = useId();
  const first = useRef<HTMLInputElement | null>(null);
  const keys = Object.keys(fields).filter((k) => k !== "id");
  const [draft, setDraft] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      keys.map((k) => [
        k,
        typeof fields[k] === "boolean"
          ? (fields[k] as boolean)
          : shown(k, fields[k], numberFormat),
      ]),
    ),
  );
  useEffect(() => first.current?.focus(), []);

  function submit(e: FormEvent) {
    e.preventDefault();
    const out: Record<string, Prim> = { ...fields };
    for (const k of keys) {
      const v = draft[k];
      out[k] =
        typeof v === "boolean" ? v : parsed(k, v, fields[k], numberFormat);
    }
    onSave(out);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3"
      aria-label={t("editTitle")}
    >
      {keys.map((k, i) => {
        const v = draft[k];
        const id = `${formId}-${k}`;
        return (
          <div key={k} className="space-y-1 text-sm">
            <label htmlFor={id} className="font-medium text-on-surface">
              <FieldLabel field={k} />
            </label>
            {typeof v === "boolean" ? (
              <input
                id={id}
                type="checkbox"
                className="ms-2 size-4 accent-primary"
                checked={v}
                ref={i === 0 ? first : undefined}
                onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })}
              />
            ) : (
              <Input
                id={id}
                dir="auto"
                value={v}
                ref={i === 0 ? first : undefined}
                onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
              />
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant="outline" disabled={busy}>
          {t("saveEdit")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
