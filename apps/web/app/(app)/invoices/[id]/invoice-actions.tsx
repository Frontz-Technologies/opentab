"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { storedErrorsText } from "@opentab/country-kit";
import { toast } from "sonner";
import { isForbidden } from "@/components/forms/is-forbidden";
import {
  CheckCircle2,
  Download,
  FileCheck2,
  History,
  RefreshCw,
  Send,
  Trash2,
  Undo2,
} from "lucide-react";
import type { Invoice } from "@opentab/db/schema";
import {
  INVOICE_STATUS,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";
import { Button } from "@/components/ui/button";
import type { RemoteCopy } from "@/lib/country/remote-copy";
import {
  CANCEL_IN_PROGRESS_CODE,
  CANCEL_NOT_VOID_CODE,
  CANCEL_UNSUPPORTED_CODE,
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  DOCUMENT_NOT_FOUND_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  EXTERNAL_INVOICE_CODE,
  DOCUMENT_NOT_SENDABLE_CODE,
  NO_CREDENTIALS_CODE,
  PARENT_NOT_CONFIRMED_CODE,
  SEVERAL_PARENTS_NOT_SUPPORTED_CODE,
  TAXES_NOT_SUPPORTED_CODE,
  VOIDED_DURING_SEND_CODE,
  SEND_ALREADY_CONFIRMED_CODE,
  SEND_CHECK_FAILED_CODE,
  SEND_IN_PROGRESS_CODE,
  SEND_NEEDS_CHECK_CODE,
} from "@/lib/config";
import {
  publishInvoice,
  sendInvoice,
  markAsPaid,
  cancelInvoice,
  deleteInvoice,
} from "../actions";
import {
  retryIntegrationSubmission,
  cancelIntegrationSubmission,
} from "../integration-actions";

const CANCEL_ERROR_KEYS = {
  [DIRECT_SUBMISSION_DISABLED_CODE]: "directSubmissionOff",
  [NO_CREDENTIALS_CODE]: "mydataCancelNoCredentials",
  [CANCEL_UNSUPPORTED_CODE]: "mydataCancelNoCancel",
  [CANCEL_NOT_VOID_CODE]: "mydataCancelNotVoid",
  [CANCEL_IN_PROGRESS_CODE]: "mydataCancelInProgress",
  [SEND_IN_PROGRESS_CODE]: "sendInProgress",
  [SEND_UNCLEAR_CODE]: "sendUnclear",
  [SEND_NEEDS_CHECK_CODE]: "sendNeedsCheck",
} as const;

/** Message key for a failed cancel at the tax system that has its own translated text. */
function cancelErrorKey(code: string | undefined) {
  return code && Object.hasOwn(CANCEL_ERROR_KEYS, code)
    ? CANCEL_ERROR_KEYS[code as keyof typeof CANCEL_ERROR_KEYS]
    : null;
}

const RETRY_ERROR_KEYS = {
  [DIRECT_SUBMISSION_DISABLED_CODE]: "directSubmissionOff",
  [SEND_CHECK_FAILED_CODE]: "sendCheckFailed",
  [SEND_NEEDS_CHECK_CODE]: "sendNeedsCheck",
  [SEND_IN_PROGRESS_CODE]: "sendInProgress",
  [SEND_ALREADY_CONFIRMED_CODE]: "sendAlreadyConfirmed",
  [DOCUMENT_NOT_SENDABLE_CODE]: "sendNotAllowed",
  [DOCUMENT_NOT_FOUND_CODE]: "sendDocumentNotFound",
  [DOCUMENT_KIND_NOT_SUPPORTED_CODE]: "sendKindNotSupported",
  [TAXES_NOT_SUPPORTED_CODE]: "sendTaxesNotSupported",
  [SEVERAL_PARENTS_NOT_SUPPORTED_CODE]: "sendSeveralParents",
  [PARENT_NOT_CONFIRMED_CODE]: "sendParentNotConfirmed",
  [VOIDED_DURING_SEND_CODE]: "sendVoidedDuringSend",
} as const;

/** Message key for a Retry failure that has its own translated text. */
function retryErrorKey(code: string | undefined) {
  return code && Object.hasOwn(RETRY_ERROR_KEYS, code)
    ? RETRY_ERROR_KEYS[code as keyof typeof RETRY_ERROR_KEYS]
    : null;
}

const CREDITABLE_STATUSES: number[] = [
  INVOICE_STATUS.SENT,
  INVOICE_STATUS.PAID,
  INVOICE_STATUS.CANCELLED,
];

/** Hidden once the credit notes cover the whole invoice. */
function IssueCreditNoteButton({
  invoice,
  fullyCredited,
}: {
  invoice: Invoice;
  fullyCredited: boolean;
}) {
  const t = useTranslations("invoices");
  const router = useRouter();
  if (fullyCredited || !CREDITABLE_STATUSES.includes(invoice.status)) {
    return null;
  }
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => router.push(`/credit-notes/new?invoiceId=${invoice.id}`)}
    >
      <Undo2 className="h-4 w-4 mr-1" />
      {t("issueCreditNote")}
    </Button>
  );
}

type ActionResult = {
  success: boolean;
  error?: string;
  remoteCopies?: RemoteCopy[];
};

// Cancelling a confirmed invoice goes to the tax authority only when sending is
// on; when it is off the invoice stays valid there.
type Translate = ReturnType<typeof useTranslations>;

function reportResult(result: ActionResult, t: Translate, tCommon: Translate) {
  for (const copy of result.success ? (result.remoteCopies ?? []) : []) {
    if (!copy.cancelled) toast.warning(t(`cancelRemote.${copy.reason}`));
  }
  if (isForbidden(result)) toast.error(tCommon("noPermission"));
  else if (!result.success && result.error === EXTERNAL_INVOICE_CODE) {
    toast.error(tCommon("externalInvoiceRefused"));
  }
}

function cancelConfirmKey(confirmed: boolean, sending: boolean) {
  if (!confirmed) return "cancelConfirm";
  return sending ? "cancelConfirmTax" : "cancelConfirmStaysAtMydata";
}

interface InvoiceActionsProps {
  invoice: Invoice;
  mydataStatus?: number | null;
  /** Sending also sends the invoice to the tax authority. */
  sendsToTaxAuthority?: boolean;
  /** The tax system holds a confirmed copy, so cancelling here does not cancel it there. */
  confirmedAtMydata?: boolean;
  /** The credit notes already cover the whole invoice: nothing left to credit. */
  fullyCredited?: boolean;
}

export function InvoiceActions({
  invoice,
  mydataStatus,
  sendsToTaxAuthority = false,
  confirmedAtMydata = false,
  fullyCredited = false,
}: InvoiceActionsProps) {
  const t = useTranslations("invoices");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleAction(
    action: (id: string) => Promise<ActionResult>,
    confirmMessage: string,
    redirectTo?: string,
  ) {
    if (!confirm(confirmMessage)) return;
    startTransition(async () => {
      const result = await action(invoice.id);
      if (result.success && redirectTo) {
        router.push(redirectTo);
      }
      reportResult(result, t, tCommon);
    });
  }

  // An invoice issued elsewhere is a read-only copy: the only action left is
  // to record that it was paid.
  if (invoice.origin === "external") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-on-surface-variant">
          {t("importedReadOnly")}
        </span>
        {invoice.status === INVOICE_STATUS.SENT && (
          <Button
            size="sm"
            onClick={() => handleAction(markAsPaid, t("paidConfirm"))}
            disabled={isPending}
          >
            <CheckCircle2 className="h-4 w-4 mr-1" />
            {t("markAsPaid")}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            window.open(`/api/invoices/${invoice.id}/activity.csv`, "_blank")
          }
        >
          <History className="h-4 w-4 mr-1" />
          {t("downloadActivityCsv")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {invoice.status === INVOICE_STATUS.DRAFT && (
        <>
          <Button
            size="sm"
            onClick={() => handleAction(publishInvoice, t("publishConfirm"))}
            disabled={isPending}
          >
            <FileCheck2 className="h-4 w-4 mr-1" />
            {t("publish")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              handleAction(deleteInvoice, t("deleteConfirm"), "/invoices")
            }
            disabled={isPending}
          >
            <Trash2 className="h-4 w-4 mr-1" />
            {t("delete")}
          </Button>
        </>
      )}
      {invoice.status === INVOICE_STATUS.PUBLISHED && (
        <>
          <Button
            size="sm"
            onClick={() =>
              handleAction(
                sendInvoice,
                t(sendsToTaxAuthority ? "sendConfirmTax" : "sendConfirm"),
              )
            }
            disabled={isPending}
          >
            <Send className="h-4 w-4 mr-1" />
            {t("send")}
          </Button>
        </>
      )}
      {(invoice.status === INVOICE_STATUS.SENT ||
        invoice.status === INVOICE_STATUS.PUBLISHED) && (
        <>
          <Button
            size="sm"
            onClick={() => handleAction(markAsPaid, t("paidConfirm"))}
            disabled={isPending}
          >
            <CheckCircle2 className="h-4 w-4 mr-1" />
            {t("markAsPaid")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              handleAction(
                cancelInvoice,
                t(cancelConfirmKey(confirmedAtMydata, sendsToTaxAuthority)),
              )
            }
            disabled={isPending}
          >
            {t("cancel")}
          </Button>
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => window.open(`/api/invoices/${invoice.id}/pdf`, "_blank")}
      >
        <Download className="h-4 w-4 mr-1" />
        {t("downloadPdf")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          window.open(`/api/invoices/${invoice.id}/activity.csv`, "_blank")
        }
      >
        <History className="h-4 w-4 mr-1" />
        {t("downloadActivityCsv")}
      </Button>
      <IssueCreditNoteButton invoice={invoice} fullyCredited={fullyCredited} />
      {mydataStatus !== null &&
        mydataStatus !== undefined &&
        mydataStatus !== COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED &&
        mydataStatus !== COUNTRY_INTEGRATION_SUBMISSION_STATUS.CANCELLED &&
        invoice.status !== INVOICE_STATUS.DRAFT &&
        invoice.status !== INVOICE_STATUS.CANCELLED && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              startTransition(async () => {
                const result = await retryIntegrationSubmission(invoice.id);
                if (result.success) {
                  toast.success(t("mydataRetrySuccess"));
                } else if (isForbidden(result)) {
                  toast.error(tCommon("noPermission"));
                } else if (retryErrorKey(result.errorCode)) {
                  toast.error(t(retryErrorKey(result.errorCode)!));
                } else if (result.error) {
                  toast.error(storedErrorsText(result.error, t));
                }
                router.refresh();
              });
            }}
            disabled={isPending}
          >
            <RefreshCw className="h-4 w-4 mr-1" />
            {t("mydataRetry")}
          </Button>
        )}
      {mydataStatus === COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!confirm(t("mydataCancelConfirm"))) return;
            startTransition(async () => {
              const result = await cancelIntegrationSubmission(invoice.id);
              const cancelKey = cancelErrorKey(result.errorCode);
              if (result.success) {
                toast.success(t("mydataCancelSuccess"));
              } else if (isForbidden(result)) {
                toast.error(tCommon("noPermission"));
              } else if (cancelKey) {
                toast.error(t(cancelKey));
              } else if (result.error) {
                toast.error(storedErrorsText(result.error, t));
              }
              router.refresh();
            });
          }}
          disabled={isPending}
        >
          {t("mydataCancel")}
        </Button>
      )}
    </div>
  );
}
