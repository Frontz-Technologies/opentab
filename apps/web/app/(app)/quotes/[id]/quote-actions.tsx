"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Receipt, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Quote } from "@opentab/db/schema";
import { QUOTE_STATUS } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { callAction } from "@/components/forms/call-action";
import { isForbidden } from "@/components/forms/is-forbidden";
import { INVOICE_SAVE_FAILED_CODE } from "@/lib/config";
import {
  sendQuote,
  acceptQuote,
  rejectQuote,
  convertToInvoice,
  deleteQuote,
} from "../actions";

interface QuoteActionsProps {
  quote: Quote;
}

export function QuoteActions({ quote }: QuoteActionsProps) {
  const t = useTranslations("quotes");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleAction(
    action: (id: string) => Promise<{
      success: boolean;
      error?: string;
      invoiceId?: string;
    }>,
    confirmMessage: string,
    redirectTo?: string,
  ) {
    if (!confirm(confirmMessage)) return;
    startTransition(async () => {
      const result = await callAction(() => action(quote.id));
      if (!result) {
        toast.error(tCommon("invoiceSaveFailed"));
        return;
      }
      if (isForbidden(result)) toast.error(tCommon("noPermission"));
      else if (result.error === INVOICE_SAVE_FAILED_CODE) {
        toast.error(tCommon("invoiceSaveFailed"));
      }
      if (result.success) {
        if (redirectTo) {
          router.push(redirectTo);
        } else if (result.invoiceId) {
          router.push(`/invoices/${result.invoiceId}`);
        }
      }
    });
  }

  return (
    <div className="flex gap-2">
      {quote.status === QUOTE_STATUS.DRAFT && (
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              handleAction(sendQuote, "Send this quote to the client?")
            }
            disabled={isPending}
          >
            <Send className="h-4 w-4 mr-1" />
            {t("send")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              handleAction(deleteQuote, t("deleteConfirm"), "/quotes")
            }
            disabled={isPending}
          >
            <Trash2 className="h-4 w-4 mr-1" />
            {t("delete")}
          </Button>
        </>
      )}
      {quote.status === QUOTE_STATUS.SENT && (
        <>
          <Button
            size="sm"
            onClick={() => handleAction(acceptQuote, "Accept this quote?")}
            disabled={isPending}
          >
            {t("accept")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleAction(rejectQuote, "Reject this quote?")}
            disabled={isPending}
          >
            {t("reject")}
          </Button>
        </>
      )}
      {quote.status === QUOTE_STATUS.ACCEPTED && (
        <Button
          size="sm"
          onClick={() => handleAction(convertToInvoice, t("convertConfirm"))}
          disabled={isPending}
        >
          <Receipt className="h-4 w-4 mr-1" />
          {t("convertToInvoice")}
        </Button>
      )}
    </div>
  );
}
