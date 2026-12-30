"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cancelCopyAgain } from "../sale-actions";
import { copyOf } from "../sale-copy";
import { useSaleRun } from "@/components/documents/sale-run";
import type { SaleDetail } from "../sale-load";
import { saleKindOf } from "../sale-screen";
import { ResolveSendDialog } from "./resolve-send-dialog";

/** What a person can do about the copy at the tax authority: settle a send nobody knows the result of, or ask for the cancel again. */
export function SaleCopyActions({ sale }: { sale: SaleDetail }) {
  const t = useTranslations("saleActions");
  const { run, pending } = useSaleRun();
  const [deciding, setDeciding] = useState(false);
  const { copy, word } = copyOf(sale);
  const valid = ["valid_at_tax_authority", "maybe_valid_at_tax_authority"];
  const again =
    sale.kind === "invoice" &&
    sale.status === "void" &&
    sale.notices.some((n) => valid.includes(n));
  return (
    <div className="space-y-2">
      {word === "unclear" && (
        <>
          <p className="text-sm text-on-surface/60">{t("decideHint")}</p>
          <Button size="sm" onClick={() => setDeciding(true)}>
            {t("decideTitle")}
          </Button>
          {deciding && (
            <ResolveSendDialog
              id={sale.id}
              kind={saleKindOf(sale.kind)}
              onClose={() => setDeciding(false)}
            />
          )}
        </>
      )}
      {again &&
        (copy?.status === "stated" ? (
          <p className="text-sm text-on-surface/60">{t("cancelAgainStated")}</p>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              run(
                () => cancelCopyAgain({ id: sale.id }),
                () => toast.success(t("cancelQueued")),
              )
            }
          >
            {t("cancelAgain")}
          </Button>
        ))}
    </div>
  );
}
