"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useRefusal } from "@/components/forms/use-refusal";
import type { CapabilityResult } from "@/lib/capabilities";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import type { SupplierContactOption } from "./supplier-combobox";

interface ContactQuickCreatePrefill {
  supplierName: string;
  supplierVat: string;
  address?: string;
  city?: string;
  postalCode?: string;
  taxOffice?: string;
}

export interface ContactQuickCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefill: ContactQuickCreatePrefill;
  createSupplierContact: (
    input: ContactQuickCreatePrefill,
  ) => Promise<CapabilityResult<SupplierContactOption>>;
  onSaved: (contact: SupplierContactOption) => void;
}

export function ContactQuickCreateDialog({
  open,
  onOpenChange,
  prefill,
  createSupplierContact,
  onSaved,
}: ContactQuickCreateDialogProps) {
  const t = useTranslations("contacts");
  const tCommon = useTranslations("common");
  const refusal = useRefusal(purchaseErrorKey);
  const [name, setName] = React.useState(prefill.supplierName);
  const [vat, setVat] = React.useState(prefill.supplierVat);
  const [address, setAddress] = React.useState(prefill.address ?? "");
  const [city, setCity] = React.useState(prefill.city ?? "");
  const [postalCode, setPostalCode] = React.useState(prefill.postalCode ?? "");
  const [taxOffice, setTaxOffice] = React.useState(prefill.taxOffice ?? "");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Reset the fields each time the dialog opens.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(prefill.supplierName);
      setVat(prefill.supplierVat);
      setAddress(prefill.address ?? "");
      setCity(prefill.city ?? "");
      setPostalCode(prefill.postalCode ?? "");
      setTaxOffice(prefill.taxOffice ?? "");
      setError(null);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const out = await createSupplierContact({
      supplierName: name,
      supplierVat: vat,
      address,
      city,
      postalCode,
      taxOffice,
    });
    setPending(false);
    if (out.ok) {
      onSaved(out.data);
      onOpenChange(false);
    } else setError(refusal(out.error).text);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addContactDialogTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSave} className="space-y-3">
          <Input
            value={name}
            maxLength={255}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("contactName")}
            required
          />
          <Input
            value={vat}
            maxLength={50}
            onChange={(e) => setVat(e.target.value)}
            placeholder={t("vatNumber")}
          />
          <Input
            value={address}
            maxLength={255}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={t("addressLine1")}
          />
          <div className="grid grid-cols-2 gap-2">
            <Input
              value={city}
              maxLength={100}
              onChange={(e) => setCity(e.target.value)}
              placeholder={t("city")}
            />
            <Input
              value={postalCode}
              maxLength={20}
              onChange={(e) => setPostalCode(e.target.value)}
              placeholder={t("postalCode")}
            />
          </div>
          <Input
            value={taxOffice}
            maxLength={255}
            onChange={(e) => setTaxOffice(e.target.value)}
            placeholder={t("taxOffice")}
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "..." : tCommon("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
