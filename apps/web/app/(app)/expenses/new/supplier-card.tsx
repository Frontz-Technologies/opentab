"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";
import { ContactQuickCreateDialog } from "@/components/expenses/contact-quick-create-dialog";
import { SupplierCombobox } from "@/components/expenses/supplier-combobox";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { isCountrySupportedByAnySource } from "@/lib/business-lookup/registry";
import type { ContactWithVat as Contact } from "@/lib/contacts";
import { detectCountryFromTaxId } from "@/lib/utils";
import {
  addSupplierContact,
  findContactByTaxId,
} from "../bill-supplier-actions";
import { lookupVat } from "../../contacts/actions";
import type { BillFields } from "./form-values";
import type { BillReceipt } from "./use-bill-receipt";

const canonical = (vat: string) => vat.trim().replace(/\s/g, "").toUpperCase();

type Patch = (change: Partial<BillFields>) => void;

interface Props {
  fields: BillFields;
  patch: Patch;
  contacts: Contact[];
  receipt: BillReceipt;
  orgCountryCode?: string | null;
  /** The picked contact's own currency; a stored expense keeps the one it has. */
  followCurrency: (currency: string | null | undefined) => void;
  /** Why the supplier is refused, after a save attempt. */
  error?: string;
  /** What a missing supplier means right now. */
  hint?: string;
}

/**
 * A tax ID the person or a receipt wrote that is a saved contact's picks that
 * contact; the one the form opened with is left as it is. Answers the name, for a short notice.
 */
function useContactByVat({
  fields,
  patch,
  receipt,
  followCurrency,
}: Pick<Props, "fields" | "patch" | "receipt" | "followCurrency">) {
  const [checked, setChecked] = useState<string | null>(null);
  const [matched, setMatched] = useState<string | null>(null);
  const latest = useRef({ fields, patch, receipt, followCurrency });
  useEffect(() => {
    latest.current = { fields, patch, receipt, followCurrency };
  });
  const opened = useRef<string | null>(canonical(fields.supplierVat));

  useEffect(() => {
    const vat = canonical(fields.supplierVat);
    if (vat !== opened.current) opened.current = null;
    if (!vat || vat === opened.current) return;
    if (fields.contactId || checked === vat) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const answer = await findContactByTaxId({ taxId: vat });
      const found = answer.ok ? answer.data.contact : null;
      // A newer keystroke wins: a late answer must not overwrite it.
      if (cancelled) return;
      setChecked(vat);
      if (!found) return;
      const { fields: now, patch: set, receipt: read } = latest.current;
      const next = {
        contactId: found.id,
        supplierName: found.displayName ?? "",
        supplierVat: found.vatNumber ?? "",
      };
      read.vatMatched({
        before: {
          supplierName: now.supplierName,
          supplierVat: now.supplierVat,
        },
        match: next,
      });
      set(next);
      latest.current.followCurrency(found.defaultCurrency);
      setMatched(found.displayName ?? "");
      setTimeout(() => setMatched(null), 4000);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fields.supplierVat, fields.contactId, checked]);

  return { matched, checked, forget: () => setChecked(null) };
}

function Picked({
  contact,
  name,
  vat,
  onClear,
}: {
  contact?: Contact;
  name: string;
  vat: string;
  onClear: () => void;
}) {
  const tCommon = useTranslations("common");
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-container-low px-3.5 py-3 border border-outline/15">
      <div className="flex flex-col min-w-0">
        <span className="text-sm font-medium text-on-surface truncate">
          {contact?.displayName ?? name}
        </span>
        {(contact?.vatNumber ?? vat) && (
          <span className="text-xs text-on-surface-variant font-mono tracking-tight truncate">
            {contact?.vatNumber ?? vat}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 text-xs text-on-surface-variant hover:text-on-surface px-2 py-1 rounded hover:bg-surface-container-high transition-colors"
      >
        {tCommon("clear")}
      </button>
    </div>
  );
}

function TaxIdRow({
  fields,
  patch,
  receipt,
  orgCountryCode,
}: Pick<Props, "fields" | "patch" | "receipt" | "orgCountryCode">) {
  const t = useTranslations("contacts");
  const [looking, setLooking] = useState(false);

  async function lookup() {
    const vat = fields.supplierVat.trim();
    if (!vat) return;
    setLooking(true);
    try {
      const result = await lookupVat(vat);
      const name = result.ok ? result.data.company.name : "";
      if (name) {
        patch({ supplierName: name });
        toast.success(t("vatLookupSuccess"));
      } else {
        toast.error(t("vatLookupError"));
      }
    } catch {
      toast.error(t("vatLookupError"));
    }
    setLooking(false);
  }

  const country = detectCountryFromTaxId(
    fields.supplierVat.trim(),
    orgCountryCode,
  );
  return (
    <div className="flex flex-col sm:flex-row gap-2">
      <div
        className={`sm:w-[60%] ${previewClass(receipt.previewFields.has("supplierVat"))}`}
      >
        <Input
          value={fields.supplierVat}
          onChange={(e) => {
            receipt.releaseSupplier("supplierVat");
            patch({ supplierVat: e.target.value });
          }}
          placeholder={t("vatNumber")}
          aria-label={t("vatNumber")}
          maxLength={50}
        />
      </div>
      {isCountrySupportedByAnySource(country) && (
        <button
          type="button"
          onClick={lookup}
          disabled={looking}
          className="sm:w-[40%] h-10 px-3 rounded-md bg-surface-container-high text-on-surface font-label text-sm hover:bg-surface-container-highest transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          {looking ? "..." : t("vatLookup")}
        </button>
      )}
    </div>
  );
}

export const previewClass = (previewed: boolean) =>
  previewed
    ? "rounded-lg bg-primary/10 outline outline-1 outline-primary/15 outline-offset-0 transition-colors duration-200"
    : "";

/** Who the expense is owed to: a saved contact, or just a name and tax ID. */
export function SupplierCard(props: Props) {
  const { fields, patch, contacts, receipt, error, hint } = props;
  const t = useTranslations("expenses");
  const [creating, setCreating] = useState(false);
  const { followCurrency } = props;
  const found = useContactByVat({ fields, patch, receipt, followCurrency });
  const contact = contacts.find((c) => c.id === fields.contactId);
  const vat = canonical(fields.supplierVat);

  return (
    <div className={`${CARD} space-y-4`}>
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("supplier")}
      </h2>
      {/* The answer of the tax ID check changes what is shown here: the height
          of the fullest state is kept, so no answer pushes Save down under the
          pointer. */}
      <div className="min-h-[12.5rem] space-y-4 sm:min-h-[9.5rem]">
        {fields.contactId ? (
          <Picked
            contact={contact}
            name={fields.supplierName}
            vat={fields.supplierVat}
            onClear={() => {
              receipt.releaseSupplier(null);
              patch({ contactId: "", supplierName: "", supplierVat: "" });
              found.forget();
            }}
          />
        ) : (
          <>
            <div
              className={previewClass(
                receipt.previewFields.has("supplierName"),
              )}
              data-invalid={error ? "" : undefined}
              tabIndex={error ? -1 : undefined}
            >
              <SupplierCombobox
                value={fields.supplierName}
                onChange={(supplierName) => {
                  receipt.releaseSupplier("supplierName");
                  patch({ supplierName });
                }}
                onSelect={(c) => {
                  receipt.releaseSupplier(null);
                  const currency = contacts.find(
                    (x) => x.id === c.id,
                  )?.defaultCurrency;
                  patch({
                    contactId: c.id,
                    supplierName: c.displayName,
                    supplierVat: c.vatNumber ?? "",
                  });
                  followCurrency(currency);
                }}
                contacts={contacts}
                placeholder={t("selectOrTypeSupplier")}
              />
            </div>
            <TaxIdRow {...props} />
            {fields.supplierName.trim() && vat && found.checked === vat && (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="group flex items-center gap-2 min-w-0 max-w-full self-start rounded-md bg-primary/5 px-3 py-2 text-sm text-primary hover:bg-primary/10 transition-colors"
              >
                <Sparkles className="h-4 w-4 opacity-70 group-hover:opacity-100 shrink-0 transition-opacity" />
                <span className="min-w-0 truncate">
                  {t("addAsContact", { name: fields.supplierName.trim() })}
                </span>
              </button>
            )}
          </>
        )}
        {found.matched && (
          <p
            role="status"
            className="rounded-md border border-tertiary/20 bg-tertiary/10 px-3 py-2 text-xs text-tertiary truncate"
          >
            {t("vatMatchedSwitching", { name: found.matched })}
          </p>
        )}
        {error ? (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        ) : (
          hint && <p className="text-xs text-on-surface-variant">{hint}</p>
        )}
      </div>
      <ContactQuickCreateDialog
        open={creating}
        onOpenChange={setCreating}
        prefill={{
          supplierName: fields.supplierName,
          supplierVat: fields.supplierVat,
        }}
        createSupplierContact={addSupplierContact}
        onSaved={(c) =>
          patch({
            contactId: c.id,
            supplierName: c.displayName,
            supplierVat: c.vatNumber ?? "",
          })
        }
      />
    </div>
  );
}
