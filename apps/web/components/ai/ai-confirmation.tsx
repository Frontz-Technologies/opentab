"use client";

import { useTranslations } from "next-intl";

type AiConfirmationProps = {
  toolName: string;
  input: unknown;
  disabled?: boolean;
  onRespond: (approved: boolean) => void;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Approve and reject card for a write tool call the SDK paused. */
export function AiConfirmation({
  toolName,
  input,
  disabled = false,
  onRespond,
}: AiConfirmationProps) {
  const t = useTranslations("ai.approval");
  const data = asRecord(input);
  const itemCount = Array.isArray(data.items) ? data.items.length : 0;

  const details: string[] = [];
  if (toolName === "createDraftExpense") {
    details.push(t("expenseDate", { date: asText(data.expenseDate) }));
    details.push(t("lineItems", { count: itemCount }));
    if (asText(data.contactId)) {
      details.push(t("supplierId", { id: asText(data.contactId) }));
    } else if (asText(data.contactName)) {
      details.push(t("supplier", { name: asText(data.contactName) }));
    } else {
      details.push(t("noSupplier"));
    }
  } else if (toolName === "createDraftInvoice") {
    details.push(t("contactId", { id: asText(data.contactId) }));
    details.push(t("issueDate", { date: asText(data.issueDate) }));
    details.push(t("lineItems", { count: itemCount }));
  }

  const title =
    toolName === "createDraftExpense"
      ? t("createDraftExpense")
      : toolName === "createDraftInvoice"
        ? t("createDraftInvoice")
        : t("runTool", { tool: toolName });

  return (
    <div className="rounded-2xl border border-warning/30 bg-warning/10 px-4 py-3">
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("title")}
      </p>
      <p className="mt-2 text-sm font-medium text-on-surface">{title}</p>
      <ul className="mt-3 space-y-1 text-sm text-on-surface/70">
        {details.map((detail) => (
          <li key={detail}>{detail}</li>
        ))}
      </ul>
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRespond(true)}
          className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("approve")}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRespond(false)}
          className="rounded-xl border border-on-surface/20 px-4 py-2 text-sm font-medium text-on-surface transition-colors hover:bg-on-surface/5 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("reject")}
        </button>
      </div>
    </div>
  );
}
