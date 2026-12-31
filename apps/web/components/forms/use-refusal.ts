"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import {
  useDateFormat,
  useNumberFormat,
} from "@/components/providers/number-format-provider";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { formatMoney } from "@/lib/currency";
import { saleErrorKey } from "@/lib/invoicing/client";
import { formatUserDate } from "@/lib/user-format";
import { capabilityErrorMessage } from "./capability-error";

/** An error the screen found or already named by its text key, its dates written for the user. */
export type FormError = {
  key: string;
  amount?: string;
  start?: string;
  end?: string;
  line?: number;
  documentId?: string;
  inboxId?: string;
  /** The form field the text names. */
  field?: string;
};

/**
 * The one way to word a refused capability: the reason table of `keyOf` (an
 * expense passes `purchaseErrorKey`), else the general capability text.
 */
export function useRefusal(keyOf: typeof saleErrorKey = saleErrorKey) {
  const t = useTranslations("saleErrors");
  const tForm = useTranslations("saleForm");
  const tCommon = useTranslations("common");
  const dateFormat = useDateFormat();
  const numberFormat = useNumberFormat();
  return useCallback(
    /** With `currencyCode`, the amount of the refusal is money in that currency. */
    (refused: CapabilityErrorDto | FormError, currencyCode?: string) => {
      const found = "key" in refused ? refused : keyOf(refused);
      const { key, amount, start, end, line, documentId } = found;
      const inboxId = "inboxId" in found ? found.inboxId : undefined;
      const field = "field" in found ? found.field : undefined;
      const day = (value = "") =>
        value &&
        formatUserDate(new Date(`${value}T00:00:00Z`), {
          dateFormat,
          timeZone: "UTC",
        });
      // The issues of a refused input are English text for a model.
      const general =
        key === "generic" &&
        !("key" in refused) &&
        refused.code !== "invalid_input";
      const reason = general
        ? capabilityErrorMessage(refused, tCommon)
        : t(key, {
            amount:
              currencyCode && amount !== undefined
                ? formatMoney(Number(amount), currencyCode, { numberFormat })
                : (amount ?? ""),
            start: day(start),
            end: day(end),
          });
      const text = field
        ? tForm("onField", {
            field: tForm(`field.${field}`),
            message: reason,
          })
        : reason;
      return {
        key,
        text:
          line === undefined ? text : tForm("onLine", { line, message: text }),
        line,
        documentId,
        inboxId,
      };
    },
    [keyOf, t, tForm, tCommon, dateFormat, numberFormat],
  );
}
