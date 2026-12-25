"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { createContact } from "../../contacts/actions";

interface SaveSupplierBannerProps {
  expenseId: string;
  supplierName: string | null;
  supplierVat: string | null;
}

export function SaveSupplierBanner({
  supplierName,
  supplierVat,
}: SaveSupplierBannerProps) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tContacts = useTranslations("contacts");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || !supplierName) return null;

  function handleSave() {
    const formData = new FormData();
    formData.set("type", "supplier");
    formData.set("classification", "business");
    formData.set("company", supplierName!);
    if (supplierVat) formData.set("vatNumber", supplierVat);
    startTransition(async () => {
      const result = await createContact(formData);
      if (result.ok) {
        router.refresh();
        setDismissed(true);
      } else if (result.error.code === "forbidden") {
        toast.error(tCommon("noPermission"));
      } else if (result.error.code === "invalid_input") {
        toast.error(tContacts("taxIdUnreadable"));
      }
    });
  }

  return (
    <div className="bg-secondary-container/30 border border-on-secondary-container/20 rounded-xl p-4 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <UserPlus className="h-5 w-5 text-on-secondary-container" />
        <div>
          <p className="text-sm font-medium text-on-surface">
            {t("saveSupplierPrompt")}
          </p>
          <p className="text-xs text-on-surface/60">
            {supplierName}
            {supplierVat ? `, ${supplierVat}` : ""}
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
