"use client";

import { useMemo, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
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
  const tWhy = useTranslations("documents.notDraftable");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // The expense that has the purchase, with what was typed when it was found.
  const [booked, setBooked] = useState<{
    id: string;
    own?: boolean;
    which: string;
    typed: string;
  } | null>(null);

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
                ...(country && { country }),
              }),
          ...(isNew && { isNew }),
        });
      } catch {
        setError(te("generic"));
        return;
      }
      if (result.ok) {
        toast.success(
          result.supplier
            ? t("savedFor", { name: result.supplier })
            : t("saved"),
        );
        close();
        router.refresh();
      } else if (result.key === "inboxBooked" && result.documentId) {
        const found = result.booked;
        setBooked({
          id: result.documentId,
          own: found?.own,
          which: [
            found?.number,
            found?.date,
            found?.total && `${found.total} ${found.currency}`,
          ]
            .filter(Boolean)
            .join(" · "),
          typed: JSON.stringify(values),
        });
      } else if (result.key === "refused") {
        setError(tWhy(result.reason as "currency"));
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

  const bookedFor = (values: typeof BLANK) =>
    booked?.typed === JSON.stringify(values) ? booked : null;

  return { save, pending, error, bookedFor, setError };
}

/** Every ISO 3166 country code. */
const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI " +
  "BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN " +
  "CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK " +
  "FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM " +
  "HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN " +
  "KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK " +
  "ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP " +
  "NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF " +
  "TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI " +
  "VN VU WF WS XK YE YT ZA ZM ZW"
).split(" ");

/** The supplier's country, by name; none means the tax ID or the organisation says. */
function CountryChoice({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (country: string) => void;
}) {
  const t = useTranslations("documents.supplier");
  const locale = useLocale();
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames([locale], { type: "region" });
    return COUNTRY_CODES.map((code) => ({
      code,
      name: names.of(code) ?? code,
    })).sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [locale]);
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {t("country")}
      </label>
      <Select
        value={value || NEW}
        onValueChange={(v) => onChange(!v || v === NEW ? "" : String(v))}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue>
            {countries.find((c) => c.code === value)?.name ?? t("anyCountry")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NEW}>{t("anyCountry")}</SelectItem>
          {countries.map((c) => (
            <SelectItem key={c.code} value={c.code}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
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
  const booked = naming.bookedFor(values);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!values.contactId && !values.name.trim()) {
      naming.setError(t("required"));
      return;
    }
    naming.save(values, false);
  }

  const typed = (field: "name" | "taxId", max: number) => (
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
                <CountryChoice
                  id={id("country")}
                  value={values.country}
                  onChange={(country) => patch({ country })}
                />
              </>
            )}
            {naming.error && (
              <p role="alert" className="text-sm text-error">
                {naming.error}
              </p>
            )}
            {booked && (
              <div role="alert" className="space-y-2 text-sm">
                <p>{t("booked")}</p>
                {booked.which && <p>{booked.which}</p>}
                <Link href={`/expenses/${booked.id}`} className="underline">
                  {t("openIt")}
                </Link>
                {!booked.own && (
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
                )}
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
