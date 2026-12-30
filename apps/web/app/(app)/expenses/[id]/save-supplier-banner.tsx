"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { saveSupplierContact } from "../bill-supplier-actions";

interface SaveSupplierBannerProps {
  documentId: string;
  supplierName: string;
  supplierTaxId: string | null;
}

/** An expense that only names its supplier: offers to keep them as a contact. */
export function SaveSupplierBanner({
  documentId,
  supplierName,
  supplierTaxId,
}: SaveSupplierBannerProps) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tContacts = useTranslations("contacts");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  function handleSave() {
    startTransition(async () => {
      const result = await saveSupplierContact({ documentId });
      if (result.ok) setDismissed(true);
      else if (result.key === "noPermission") {
        toast.error(tCommon("noPermission"));
      } else if (result.key === "taxId") {
        toast.error(tContacts("taxIdUnreadable"));
      } else if (result.key === "periodClosed") {
        toast.error(t("supplierPeriodClosed"));
      } else toast.error(t("needs.error"));
      router.refresh();
    });
  }

  return (
    <div className="bg-secondary-container/30 border border-on-secondary-container/20 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <UserPlus className="h-5 w-5 text-on-secondary-container" />
        <div>
          <p className="text-sm font-medium text-on-surface">
            {t("saveSupplierPrompt")}
          </p>
          <p className="text-xs text-on-surface/60">
            {supplierName}
            {supplierTaxId ? `, ${supplierTaxId}` : ""}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDismissed(true)}
          disabled={isPending}
        >
          {t("skipSupplier")}
        </Button>
        <Button size="sm" onClick={handleSave} disabled={isPending}>
          {isPending ? "..." : t("saveAsSupplier")}
        </Button>
      </div>
    </div>
  );
}
