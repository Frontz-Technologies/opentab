"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import type { Contact } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SaleContactDialog } from "./sale-contact-dialog";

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

/** The client field of the sale form: pick a client or create one in a window. A created client is chosen at once and stays in the list until the page is loaded again. */
export function SaleClientField({
  contacts,
  value,
  error,
  onSelect,
}: SaleClientFieldProps) {
  const t = useTranslations("invoices");
  const [list, setList] = useState(contacts);
  const [creating, setCreating] = useState(false);

  return (
    <>
      {list.length === 0 ? (
        <EmptyEntityHint
          message={t("noClientsYet")}
          ctaLabel={t("createContact")}
          ctaOnClick={() => setCreating(true)}
        />
      ) : (
        <div className="flex items-stretch gap-2">
          <Select
            value={value || undefined}
            onValueChange={(id) => {
              const c = list.find((x) => x.id === id);
              if (c) onSelect(c);
            }}
          >
            <SelectTrigger
              id="sale-client"
              aria-label={t("client")}
              className="min-w-0 flex-1"
              aria-invalid={error ? "true" : undefined}
              aria-describedby={error ? "sale-client-error" : undefined}
            >
              <SelectValue placeholder={t("selectClient")} />
            </SelectTrigger>
            <SelectContent>
              {list.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-auto"
            aria-label={t("createContact")}
            title={t("createContact")}
            onClick={() => setCreating(true)}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
      )}
      <SaleContactDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(c) => {
          setList((prev) => [c, ...prev]);
          onSelect(c);
        }}
      />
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
