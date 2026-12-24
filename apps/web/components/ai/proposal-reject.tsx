"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/** An outline button with a translated label. */
export function Btn({
  k,
  ...props
}: { k: string } & ComponentProps<typeof Button>) {
  const t = useTranslations("ai.proposal");
  return (
    <Button type="button" variant="outline" {...props}>
      {t(k as "reject")}
    </Button>
  );
}

/** The optional note a rejection sends back to whoever proposed the change. */
export function RejectForm({
  app,
  busy,
  onReject,
  onCancel,
}: {
  /** The proposal came from a connected app, not the assistant. */
  app: boolean;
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
        {t(app ? "noteFieldApp" : "noteField")}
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
        <Btn k="cancel" variant="ghost" disabled={busy} onClick={onCancel} />
      </div>
    </div>
  );
}
