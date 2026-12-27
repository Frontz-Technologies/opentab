"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SaleContactDialog, type ClientOption } from "./sale-contact-dialog";

interface SaleClientFieldProps {
  contacts: ClientOption[];
  value: string;
  error?: string;
  onSelect: (contact: ClientOption) => void;
}

/** The client field of the sale form: pick a client or create one inline. */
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
              className="flex-1 min-w-0"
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
          <button
            type="button"
            onClick={() => setCreating(true)}
            aria-label={t("createContact")}
            title={t("createContact")}
            className="shrink-0 inline-flex h-auto w-10 items-center justify-center rounded-lg bg-surface-container-low border border-on-surface/10 text-on-surface hover:bg-surface-container hover:text-primary transition-colors"
          >
            <Plus className="h-5 w-5" />
          </button>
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
