"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useDateFormat } from "@/components/providers/number-format-provider";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { saleErrorKey } from "@/lib/invoicing/client";
import { formatUserDate } from "@/lib/user-format";
import { capabilityErrorMessage } from "./capability-error";

/** A refusal already turned into a text key, its dates written for the user. */
export type KeyRefusal = {
  ok: false;
  key: string;
  amount?: string;
  start?: string;
  end?: string;
  line?: number;
  documentId?: string;
};

/**
 * The one way to word a refused capability: the reason table of `keyOf` first
 * (an expense passes `purchaseErrorKey`), the general text of the capability
 * layer for what the table does not know.
 */
export function useRefusal(keyOf: typeof saleErrorKey = saleErrorKey) {
  const t = useTranslations("saleErrors");
  const tForm = useTranslations("saleForm");
  const tCommon = useTranslations("common");
  const dateFormat = useDateFormat();
  return useCallback(
    (refused: CapabilityErrorDto | KeyRefusal) => {
      const found = "key" in refused ? refused : keyOf(refused);
      const { key, amount, start, end, line, documentId } = found;
      const day = (value = "") =>
        "key" in refused || !value
          ? value
          : formatUserDate(new Date(`${value}T00:00:00Z`), {
              dateFormat,
              timeZone: "UTC",
            });
      // The issues of a refused input are English text for a model.
      const general =
        key === "generic" &&
        !("key" in refused) &&
        refused.code !== "invalid_input";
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
