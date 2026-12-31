"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useDateFormat } from "@/components/providers/number-format-provider";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { saleErrorKey } from "@/lib/invoicing/client";
import { formatUserDate } from "@/lib/user-format";
import { capabilityErrorMessage } from "./capability-error";

/**
 * The one way to word a refused capability: the reason table of `keyOf` (an
 * expense passes `purchaseErrorKey`), else the general capability text.
 */
export function useRefusal(keyOf: typeof saleErrorKey = saleErrorKey) {
  const t = useTranslations("saleErrors");
  const tForm = useTranslations("saleForm");
  const tCommon = useTranslations("common");
  const dateFormat = useDateFormat();
  return useCallback(
    (refused: CapabilityErrorDto) => {
      const { key, amount, start, end, line, documentId } = keyOf(refused);
      const day = (value = "") =>
        value &&
        formatUserDate(new Date(`${value}T00:00:00Z`), {
          dateFormat,
          timeZone: "UTC",
        });
      // The issues of a refused input are English text for a model.
      const general = key === "generic" && refused.code !== "invalid_input";
      const text = general
        ? capabilityErrorMessage(refused, tCommon)
        : t(key, { amount: amount ?? "", start: day(start), end: day(end) });
      return {
        key,
        text:
          line === undefined ? text : tForm("onLine", { line, message: text }),
        line,
        documentId,
      };
    },
    [keyOf, t, tForm, tCommon, dateFormat],
  );
}
