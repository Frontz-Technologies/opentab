"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createContact } from "../../contacts/actions";
import { contactRefusalText } from "./sale-contact-refusal";
import type { ClientOption } from "./sale-client-field";

interface SaleContactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (contact: ClientOption) => void;
}

/** Create-contact dialog for the invoice form. */
export function SaleContactDialog({
  open,
  onOpenChange,
  onCreated,
}: SaleContactDialogProps) {
  const t = useTranslations("invoices");
  const tCommon = useTranslations("common");
  const tContacts = useTranslations("contacts");
  const te = useTranslations("saleErrors");
  const [classification, setClassification] = useState("business");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [vat, setVat] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);

  function resetForm() {
    setClassification("business");
    setName("");
    setEmail("");
    setVat("");
    setAddress("");
  }

  function close() {
    resetForm();
    setProblem(null);
    onOpenChange(false);
  }

  async function handleSave() {
    if (!name.trim() || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const formData = new FormData();
      formData.set("type", "client");
      formData.set("classification", classification);
      formData.set("company", name);
      formData.set("email", email);
      if (classification === "business") {
        formData.set("vatNumber", vat);
        formData.set("addressLine1", address);
      }
      const result = await createContact(formData);
      if (result.ok) {
        onCreated(result.data);
        resetForm();
        setProblem(null);
        onOpenChange(false);
      } else {
        setProblem(
          contactRefusalText(result.error, {
            common: tCommon,
            contacts: tContacts,
            sale: te,
          }),
        );
      }
    } catch {
      setProblem(te("generic"));
    } finally {
      setBusy(false);
      sending.current = false;
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("createContact")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div>
            <label
              htmlFor="sale-contact-type"
              className="block text-sm font-label text-on-surface/60 mb-1"
            >
              {t("contactClassification")}{" "}
              <span className="text-tertiary">*</span>
            </label>
            <Select value={classification} onValueChange={setClassification}>
              <SelectTrigger id="sale-contact-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="business">
                  {t("classificationBusiness")}
                </SelectItem>
                <SelectItem value="government">
                  {t("classificationGovernment")}
                </SelectItem>
                <SelectItem value="individual">
                  {t("classificationIndividual")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <label
              htmlFor="sale-contact-name"
              className="block text-sm font-label text-on-surface/60 mb-1"
            >
              {classification === "business"
                ? t("companyName")
                : tContacts("contactName")}{" "}
              <span className="text-tertiary">*</span>
            </label>
            <Input
              id="sale-contact-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {classification === "business" && (
            <>
              <div>
                <label
                  htmlFor="sale-contact-vat"
                  className="block text-sm font-label text-on-surface/60 mb-1"
                >
                  {t("contactVat")}
                </label>
                <Input
                  id="sale-contact-vat"
                  value={vat}
                  onChange={(e) => setVat(e.target.value)}
                />
              </div>
              <div>
                <label
                  htmlFor="sale-contact-address"
                  className="block text-sm font-label text-on-surface/60 mb-1"
                >
                  {t("contactAddress")}
                </label>
                <Input
                  id="sale-contact-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </div>
            </>
          )}
          <div>
            <label
              htmlFor="sale-contact-email"
              className="block text-sm font-label text-on-surface/60 mb-1"
            >
              {t("contactEmail")}
            </label>
            <Input
              id="sale-contact-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          {problem && (
            <p role="alert" className="text-sm text-error">
              {problem}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              {t("cancelAction")}
            </Button>
            <Button onClick={handleSave} disabled={busy || !name.trim()}>
              {busy ? t("saving") : t("saveAction")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
