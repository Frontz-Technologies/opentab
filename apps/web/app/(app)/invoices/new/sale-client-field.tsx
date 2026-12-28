"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ClientOption = Pick<
  Contact,
  "id" | "displayName" | "defaultCurrency" | "defaultPaymentTerms"
>;

interface SaleClientFieldProps {
  contacts: ClientOption[];
  value: string;
  error?: string;
  onSelect: (contact: ClientOption) => void;
}

/** The client field of the sale form: pick a client; with none yet, a link to create one. */
export function SaleClientField({
  contacts,
  value,
  error,
  onSelect,
}: SaleClientFieldProps) {
  const t = useTranslations("invoices");

  return (
    <>
      {contacts.length === 0 ? (
        <EmptyEntityHint
          message={t("noClientsYet")}
          ctaLabel={t("createContact")}
          ctaHref="/contacts/new"
        />
      ) : (
        <Select
          value={value || undefined}
          onValueChange={(id) => {
            const c = contacts.find((x) => x.id === id);
            if (c) onSelect(c);
          }}
        >
          <SelectTrigger
            id="sale-client"
            aria-label={t("client")}
            className="w-full"
            aria-invalid={error ? "true" : undefined}
            aria-describedby={error ? "sale-client-error" : undefined}
          >
            <SelectValue placeholder={t("selectClient")} />
          </SelectTrigger>
          <SelectContent>
            {contacts.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {error && (
        <p
          id="sale-client-error"
          role="alert"
          className="mt-1 text-xs text-error"
        >
          {error}
        </p>
      )}
    </>
  );
}
