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
import { contactRefusal, type ContactField } from "./sale-contact-refusal";
import type { ClientOption } from "./sale-client-field";

interface SaleContactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (contact: ClientOption) => void;
}

function LabelledInput({
  id,
  label,
  required,
  value,
  onChange,
  type,
  invalid,
}: {
  id: string;
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  invalid?: boolean;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-label text-on-surface/60 mb-1"
      >
        {label}
        {required && <span className="text-tertiary"> *</span>}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid ? "true" : undefined}
        aria-describedby={invalid ? "sale-contact-problem" : undefined}
      />
    </div>
  );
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
  const tForm = useTranslations("saleForm");
  const [classification, setClassification] = useState("business");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [vat, setVat] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{
    text: string;
    field?: ContactField;
  } | null>(null);
  const sending = useRef(false);

  function resetForm() {
    setClassification("business");
    setName("");
    setEmail("");
    setVat("");
    setAddress("");
  }

  function close() {
    // the client is being created already: its answer belongs to this window.
    if (sending.current) return;
    resetForm();
    setProblem(null);
    onOpenChange(false);
  }

  const nameLabel =
    classification === "business" ? t("companyName") : tContacts("contactName");

  function problemText() {
    if (!problem) return "";
    const tooLong = tContacts("inputTooLong");
    const invalidValue = te("invalidValue");
    if (
      problem.field &&
      (problem.text === tooLong || problem.text === invalidValue)
    ) {
      const label =
        problem.field === "company"
          ? nameLabel
          : problem.field === "vatNumber"
            ? t("contactVat")
            : problem.field === "addressLine1"
              ? t("contactAddress")
              : t("contactEmail");
      return tForm("onField", { field: label, message: problem.text });
    }
    return problem.text;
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
      if (classification !== "individual") {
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
          contactRefusal(result.error, {
            common: tCommon,
            contacts: tContacts,
            sale: te,
          }),
        );
      }
    } catch {
      setProblem({ text: te("generic") });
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
          <LabelledInput
            id="sale-contact-name"
            label={nameLabel}
            required
            value={name}
            onChange={setName}
            invalid={problem?.field === "company"}
          />
          {classification !== "individual" && (
            <>
              <LabelledInput
                id="sale-contact-vat"
                label={t("contactVat")}
                value={vat}
                onChange={setVat}
                invalid={problem?.field === "vatNumber"}
              />
              <LabelledInput
                id="sale-contact-address"
                label={t("contactAddress")}
                value={address}
                onChange={setAddress}
                invalid={problem?.field === "addressLine1"}
              />
            </>
          )}
          <LabelledInput
            id="sale-contact-email"
            label={t("contactEmail")}
            type="email"
            value={email}
            onChange={setEmail}
            invalid={problem?.field === "email"}
          />
          {problem && (
            <p
              id="sale-contact-problem"
              role="alert"
              className="text-sm text-error"
            >
              {problemText()}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close} disabled={busy}>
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
