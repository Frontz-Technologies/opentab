"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { CreditNote } from "@opentab/db/schema";
import { CREDIT_NOTE_STATUS } from "@opentab/db/schema";
import { toast } from "sonner";
import type { RemoteCopy } from "@/lib/country/remote-copy";
import { Button } from "@/components/ui/button";
import { isForbidden } from "@/components/forms/is-forbidden";
import {
  publishCreditNote,
  sendCreditNote,
  cancelCreditNote,
  deleteCreditNote,
} from "../actions";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { creditRefusalMessage } from "../credit-refusal";

export function CreditNoteActions({
  creditNote,
  sendsToTaxAuthority = false,
  confirmedAtMydata = false,
}: {
  creditNote: CreditNote;
  /** Sending also sends the credit note to the tax authority. */
  sendsToTaxAuthority?: boolean;
  /** The tax system holds a confirmed copy; cancelling here does not cancel it there. */
  confirmedAtMydata?: boolean;
}) {
  const t = useTranslations("creditNotes");
  const tCommon = useTranslations("common");
  const numberFormat = useNumberFormat();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const cancelConfirmKey = confirmedAtMydata
    ? "cancelConfirmStaysAtMydata"
    : "cancelConfirm";

  function handleAction(
    action: (id: string) => Promise<{
      success: boolean;
      error?: string;
      remaining?: string;
      remoteCopies?: RemoteCopy[];
    }>,
    confirmMessage: string,
    redirectTo?: string,
  ) {
    if (!confirm(confirmMessage)) return;
    startTransition(async () => {
      const result = await action(creditNote.id);
      if (isForbidden(result)) {
        toast.error(tCommon("noPermission"));
        return;
      }
      if (result.success && redirectTo) router.push(redirectTo);
      for (const copy of result.success ? (result.remoteCopies ?? []) : []) {
        if (!copy.cancelled) toast.warning(t(`cancelRemote.${copy.reason}`));
      }
      const refusal = result.success
        ? null
        : creditRefusalMessage(
            t,
            result.error,
            creditNote.currencyCode,
            numberFormat,
            result.remaining,
          );
      if (refusal) toast.error(refusal);
    });
  }

  // A copy of a document issued elsewhere: nothing here changes or prints it.
  if (creditNote.origin === "external") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-on-surface-variant">
          {t("importedReadOnly")}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            window.open(
              `/api/credit-notes/${creditNote.id}/activity.csv`,
              "_blank",
            )
          }
        >
          {t("downloadActivityCsv")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {creditNote.status === CREDIT_NOTE_STATUS.DRAFT && (
        <>
          <Button
            size="sm"
            onClick={() => handleAction(publishCreditNote, t("publishConfirm"))}
            disabled={isPending}
          >
            {t("publish")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              handleAction(
                deleteCreditNote,
                t("deleteConfirm"),
                "/credit-notes",
              )
            }
            disabled={isPending}
          >
            {t("delete")}
          </Button>
        </>
      )}
      {creditNote.status === CREDIT_NOTE_STATUS.PUBLISHED && (
        <>
          <Button
            size="sm"
            onClick={() =>
              handleAction(
                sendCreditNote,
                t(sendsToTaxAuthority ? "sendConfirmTax" : "sendConfirm"),
              )
            }
            disabled={isPending}
          >
            {t("send")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleAction(cancelCreditNote, t(cancelConfirmKey))}
            disabled={isPending}
          >
            {t("cancel")}
          </Button>
        </>
      )}
      {creditNote.status === CREDIT_NOTE_STATUS.SENT && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => handleAction(cancelCreditNote, t(cancelConfirmKey))}
          disabled={isPending}
        >
          {t("cancel")}
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          window.open(`/api/credit-notes/${creditNote.id}/pdf`, "_blank")
        }
      >
        {t("downloadPdf")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          window.open(
            `/api/credit-notes/${creditNote.id}/activity.csv`,
            "_blank",
          )
        }
      >
        {t("downloadActivityCsv")}
      </Button>
    </div>
  );
}
