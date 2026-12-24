"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { getContactForCard } from "@/app/(app)/contacts/actions";
import {
  useCardContact,
  type CardContact,
  type LoadContact,
} from "./use-card-contact";

type AiConfirmationProps = {
  toolName: string;
  input: unknown;
  disabled?: boolean;
  onRespond: (approved: boolean) => void;
  /** Reads the stored contact; tests pass a stub. */
  loadContact?: LoadContact;
};

const loadFromServer = getContactForCard as unknown as LoadContact;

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
  loadContact = loadFromServer,
}: AiConfirmationProps) {
  const t = useTranslations("ai.approval");
  const data = asRecord(input);
  const itemCount = Array.isArray(data.items) ? data.items.length : 0;
  const isInvoice = toolName === "createDraftInvoice";
  const linkedId =
    isInvoice || toolName === "createDraftExpense"
      ? asText(data.contactId)
      : "";
  // The name comes from the stored contact, never from what the model wrote.
  const needsContact = isInvoice || linkedId !== "";
  const contact = useCardContact(linkedId, loadContact);
  const contactReady = !needsContact || contact.status === "found";
  const blocked =
    contact.status === "loading"
      ? "contactLoading"
      : contact.status === "missing"
        ? "contactMissing"
        : contact.status === "failed"
          ? "contactFailed"
          : null;
  const describeContact = (c: CardContact) => {
    const detail =
      c.nameCount > 1
        ? [c.city, c.taxIdEnd ? t("taxIdEnd", { end: c.taxIdEnd }) : null]
            .filter(Boolean)
            .join(", ")
        : "";
    return detail ? `${c.name} (${detail})` : c.name;
  };
  const contactText = (key: "contact" | "supplier") =>
    contact.status === "found"
      ? t(key, { name: describeContact(contact.contact) })
      : t(`${key}Unknown`);

  const details: string[] = [];
  if (toolName === "createDraftExpense") {
    details.push(t("expenseDate", { date: asText(data.expenseDate) }));
    details.push(t("lineItems", { count: itemCount }));
    if (linkedId) {
      details.push(contactText("supplier"));
    } else if (asText(data.contactName)) {
      details.push(t("supplier", { name: asText(data.contactName) }));
    } else {
      details.push(t("noSupplier"));
    }
  } else if (toolName === "createDraftInvoice") {
    details.push(contactText("contact"));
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
      {needsContact && blocked ? (
        <p role="status" className="mt-3 text-sm text-warning">
          {t(blocked)}
        </p>
      ) : null}
      <div className="mt-4 flex gap-3">
        <Button
          type="button"
          disabled={disabled || !contactReady}
          onClick={() => onRespond(true)}
        >
          {t("approve")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => onRespond(false)}
        >
          {t("reject")}
        </Button>
      </div>
    </div>
  );
}
