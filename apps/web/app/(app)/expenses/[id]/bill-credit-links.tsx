import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CARD } from "@/components/documents/sale-detail-parts";
import { MoneyDisplay } from "@/components/ui/money-display";
import type { BillDetail } from "./bill-load";

/** A bill's supplier credits, or the bill a supplier credit is for. */
export async function BillCreditLinks({ bill }: { bill: BillDetail }) {
  const t = await getTranslations("expenses");
  const links = bill.links.filter((l) => l.type === "credits" && !l.deletedAt);
  if (links.length === 0) return null;
  const title =
    bill.kind === "supplier_credit" ? "creditedTitle" : "creditsTitle";
  return (
    <div className={CARD}>
      <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
        {t(title)}
      </h3>
      <ul className="space-y-2 text-sm">
        {links.map((l) => (
          <li
            key={l.documentId}
            className="flex items-center justify-between gap-3"
          >
            <Link
              href={`/expenses/${l.documentId}`}
              className="text-on-surface hover:text-primary transition-colors"
            >
              {l.number ?? l.issueDate}
              {l.status === "void" && ` (${t("state.void")})`}
            </Link>
            {l.amount !== null && (
              <span className="font-mono">
                <MoneyDisplay amount={l.amount} currencyCode={l.currencyCode} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
