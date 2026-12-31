"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { IssuedSaleKind } from "../sale-screen";
import { resolveSendCreditNote, resolveSendInvoice } from "../sale-actions";
import { useRefusal } from "@/components/forms/use-refusal";

/** "It is not there" lets the send run again; "It is there" needs the MARK the authority gave. */
export function ResolveSendDialog(p: {
  id: string;
  kind: IssuedSaleKind;
  onClose: () => void;
}) {
  const t = useTranslations("saleActions");
  const te = useTranslations("saleErrors");
  const router = useRouter();
  const refusal = useRefusal();
  const [present, setPresent] = useState(false);
  const [mark, setMark] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function answer(absent: boolean) {
    if (!absent && !present) return setPresent(true);
    if (!absent && !mark.trim()) return setProblem(te("markInvalid"));
    setBusy(true);
    try {
      const resolve =
        p.kind === "credit_note" ? resolveSendCreditNote : resolveSendInvoice;
      const r = await resolve({
        id: p.id,
        integration: "mydata",
        answer: absent ? "absent" : "present",
        ...(!absent && { externalId: mark }),
      });
      if (r.ok) p.onClose();
      else setProblem(refusal(r.error).text);
    } catch {
      setProblem(te("generic"));
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && p.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("decideTitle")}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-on-surface/60">{t("decideHint")}</p>
        {present && (
          <Input
            aria-label={t("decideMark")}
            placeholder={t("decideMark")}
            value={mark}
            onChange={(e) => setMark(e.target.value)}
          />
        )}
        {problem && (
          <p role="alert" className="text-sm text-error">
            {problem}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => answer(true)}
          >
            {t("decideAbsent")}
          </Button>
          <Button disabled={busy} onClick={() => answer(false)}>
            {t("decidePresent")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
