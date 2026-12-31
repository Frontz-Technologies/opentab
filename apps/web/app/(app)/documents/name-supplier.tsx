"use client";

import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { BillSaveResult } from "../expenses/bill-actions";
import { nameRecordSupplierAction } from "../expenses/bill-actions";
import type { SupplierOption } from "./supplier-options";

const LABEL = "block text-sm font-label text-on-surface/60 mb-1";

/** The choice of a supplier that is not a contact yet. */
const NEW = "new";

const BLANK = { contactId: "", name: "", taxId: "", country: "" };

/** One save, and what it answered in words; `booked`: an expense has this purchase already. */
function useNaming(itemId: string, close: () => void) {
  const t = useTranslations("documents.supplier");
  const te = useTranslations("saleErrors");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<string | null>(null);

  function save(values: typeof BLANK, isNew: boolean) {
    setError(null);
    start(async () => {
      const { contactId, name, taxId, country } = values;
      let result: BillSaveResult;
      try {
        result = await nameRecordSupplierAction({
          inboundDocumentId: itemId,
          ...(contactId
            ? { contactId }
            : {
                name,
                ...(taxId.trim() && { taxId }),
                ...(country.trim() && { country: country.toUpperCase() }),
              }),
          ...(isNew && { isNew }),
        });
      } catch {
        setError(te("generic"));
        return;
      }
      if (result.ok) {
        toast.success(t("saved"));
        close();
        router.refresh();
      } else if (result.key === "inboxBooked" && result.documentId) {
        setBooked(result.documentId);
      } else {
        setError(
          te(result.key as "generic", {
            start: result.start ?? "",
            end: result.end ?? "",
            amount: result.amount ?? "",
          }),
        );
      }
    });
  }

  return { save, pending, error, booked, setError };
}

/** "Name the supplier": choose a contact or type one; the record is booked at once. */
export function NameSupplier({
  itemId,
  suppliers = [],
}: {
  itemId: string;
  suppliers?: SupplierOption[];
}) {
  const t = useTranslations("documents.supplier");
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(BLANK);
  const naming = useNaming(itemId, () => setOpen(false));
  const patch = (change: Partial<typeof BLANK>) =>
    setValues((now) => ({ ...now, ...change }));
  const id = (field: string) => `supplier-${field}-${itemId}`;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!values.contactId && !values.name.trim()) {
      naming.setError(t("required"));
      return;
    }
    naming.save(values, false);
  }

  const typed = (field: "name" | "taxId" | "country", max: number) => (
    <div>
      <label htmlFor={id(field)} className={LABEL}>
        {t(field)}
      </label>
      <Input
        id={id(field)}
        value={values[field]}
        maxLength={max}
        onChange={(e) => patch({ [field]: e.target.value })}
      />
    </div>
  );

  return (
    <>
      <Button
        type="button"
        size="sm"
        data-testid="name-supplier"
        onClick={() => setOpen(true)}
      >
        {t("action")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader className="pr-8">
            <DialogTitle>{t("action")}</DialogTitle>
            <DialogDescription>{t("body")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-3" noValidate>
            {suppliers.length > 0 && (
              <div>
                <label htmlFor={id("contact")} className={LABEL}>
                  {t("contact")}
                </label>
                <Select
                  value={values.contactId || NEW}
                  onValueChange={(v) =>
                    patch({ contactId: !v || v === NEW ? "" : String(v) })
                  }
                >
                  <SelectTrigger id={id("contact")} className="w-full">
                    <SelectValue>
                      {suppliers.find((s) => s.id === values.contactId)?.name ??
                        t("newContact")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NEW}>{t("newContact")}</SelectItem>
                    {suppliers.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!values.contactId && (
              <>
                {typed("name", 255)}
                {typed("taxId", 50)}
                {typed("country", 2)}
              </>
            )}
            {naming.error && (
              <p role="alert" className="text-sm text-error">
                {naming.error}
              </p>
            )}
            {naming.booked && (
              <div role="alert" className="space-y-2 text-sm">
                <p>{t("booked")}</p>
                <Link href={`/expenses/${naming.booked}`} className="underline">
                  {t("openIt")}
                </Link>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-3"
                  disabled={naming.pending}
                  onClick={() => naming.save(values, true)}
                >
                  {t("separate")}
                </Button>
              </div>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={naming.pending}
                data-testid="name-supplier-save"
              >
                {t("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
