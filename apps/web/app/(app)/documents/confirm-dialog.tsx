"use client";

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
import type { SourceChange } from "@/lib/documents";

/** The decisions that leave the list only after a confirm dialog. */
export type ConfirmKind =
  "ignore" | "done" | "useSource" | "undo" | "sameDocument";

export function ConfirmDialog({
  kind,
  open,
  onOpenChange,
  shown,
  pending,
  onConfirm,
}: {
  kind: ConfirmKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the body names: the amounts "Use myDATA values" applies, or the payments "Same document" keeps and voids. */
  shown?: SourceChange | { text: string };
  pending: boolean;
  onConfirm: () => void;
}) {
  const t = useTranslations("documents.action");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader className="pr-8">
          <DialogTitle>{t(`${kind}Title`)}</DialogTitle>
          <DialogDescription>
            {t(`${kind}Body`, { ...shown })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button disabled={pending} onClick={onConfirm}>
            {t(kind === "done" ? "markDone" : kind)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
