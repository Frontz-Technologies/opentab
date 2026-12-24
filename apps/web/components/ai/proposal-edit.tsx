"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FieldLabel } from "./proposal-fields";
import type { Prim } from "./proposal-model";

/** An outline button with a translated label. */
export function Btn({
  k,
  ...props
}: { k: string } & ComponentProps<typeof Button>) {
  const t = useTranslations("ai.proposal");
  return (
    <Button type="button" variant="outline" {...props}>
      {t(k as "edit")}
    </Button>
  );
}

/** The value to send back: the type of the proposed value is kept. */
function parsed(text: string, was: Prim): Prim {
  if (was === null && text === "") return null;
  const n = Number(text);
  return typeof was === "number" && text.trim() !== "" && Number.isFinite(n)
    ? n
    : text;
}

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
  const formId = useId();
  const first = useRef<HTMLInputElement | null>(null);
  const keys = Object.keys(fields).filter((k) => k !== "id");
  const [draft, setDraft] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      keys.map((k) => [
        k,
        typeof fields[k] === "boolean" ? fields[k] : String(fields[k] ?? ""),
      ]),
    ),
  );
  useEffect(() => first.current?.focus(), []);

  function submit(e: FormEvent) {
    e.preventDefault();
    const out = { ...fields };
    for (const k of keys) {
      const v = draft[k];
      out[k] = typeof v === "boolean" ? v : parsed(v, fields[k]);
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
              <Checkbox
                id={id}
                className="ms-2"
                checked={v}
                onCheckedChange={(c) => setDraft({ ...draft, [k]: c === true })}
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
        <Btn k="saveEdit" type="submit" disabled={busy} />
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

/** The optional note a rejection sends back to the assistant. */
export function RejectForm({
  busy,
  onReject,
  onCancel,
}: {
  busy: boolean;
  onReject: (note: string) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("ai.proposal");
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  useEffect(() => box.current?.focus(), []);
  return (
    <div className="mt-3 space-y-2">
      <label htmlFor={id} className="text-sm font-medium text-on-surface">
        {t("noteField")}
      </label>
      <Textarea
        id={id}
        ref={box}
        dir="auto"
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex flex-wrap gap-3">
        <Btn
          k="confirmReject"
          disabled={busy}
          onClick={() => onReject(note.trim())}
        />
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
