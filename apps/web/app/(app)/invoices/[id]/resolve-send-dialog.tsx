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
import { resolveSend } from "../sale-actions";
import type { SaleKind } from "../sale-screen";

/** "It is not there" lets the send run again; "It is there" needs the MARK the authority gave. */
export function ResolveSendDialog(p: {
  id: string;
  kind: SaleKind;
  onClose: () => void;
}) {
  const t = useTranslations("saleActions");
  const te = useTranslations("saleErrors");
  const router = useRouter();
  const [present, setPresent] = useState(false);
  const [mark, setMark] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function answer(absent: boolean) {
    if (!absent && !present) return setPresent(true);
    if (!absent && !mark.trim()) return setProblem(te("markInvalid"));
    setBusy(true);
    try {
      const r = await resolveSend({
        id: p.id,
        kind: p.kind,
        answer: absent ? "absent" : "present",
        ...(!absent && { externalId: mark }),
      });
      if (r.ok) p.onClose();
      else
        setProblem(
          te(r.key, {
            amount: r.amount ?? "",
            start: r.start ?? "",
            end: r.end ?? "",
          }),
        );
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
