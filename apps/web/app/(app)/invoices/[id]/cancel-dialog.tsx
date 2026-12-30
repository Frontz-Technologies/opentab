"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Asks before cancelling; a copy the tax authority holds as valid also offers a credit note instead. */
export function CancelDialog(p: {
  id: string;
  texts: "invoices" | "creditNotes";
  confirmKey: string;
  validCopy: boolean;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useTranslations(p.texts);
  const ta = useTranslations("saleActions");
  const router = useRouter();
  return (
    <Dialog open onOpenChange={(open) => !open && p.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("cancel")}</DialogTitle>
          <DialogDescription>{t(p.confirmKey)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={p.onClose}>
            {ta("back")}
          </Button>
          {p.validCopy && (
            <Button
              variant="outline"
              onClick={() => router.push(`/credit-notes/new?invoiceId=${p.id}`)}
            >
              {ta("creditInstead")}
            </Button>
          )}
          <Button onClick={p.onConfirm} disabled={p.pending}>
            {t("cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
