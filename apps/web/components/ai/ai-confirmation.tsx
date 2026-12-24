"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { getContactForCard } from "@/app/(app)/contacts/actions";
import { DraftInputList } from "./draft-input-list";
import { useCardContact, type LoadContact } from "./use-card-contact";

type AiConfirmationProps = {
  toolName: string;
  input: unknown;
  disabled?: boolean;
  onRespond: (approved: boolean) => void;
  /** Reads the stored contact; tests pass a stub. */
  loadContact?: LoadContact;
};

const loadFromServer: LoadContact = getContactForCard;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type Translate = ReturnType<typeof useTranslations<"ai.approval">>;
type CardContact = ReturnType<typeof useCardContact>;

/**
 * Whether Approve may be on, and the reason when it is off. A contact with no
 * name, city or tax number ending shows the user nothing to check.
 */
function approvalGate(contact: CardContact, needsContact: boolean) {
  if (!needsContact) return { ready: true, blocked: null };
  if (contact.status === "found") {
    const { name, city, taxIdEnd } = contact.contact;
    const hasIdentity = Boolean(name || city || taxIdEnd);
    return {
      ready: hasIdentity,
      blocked: hasIdentity ? null : ("contactEmpty" as const),
    };
  }
  const blocked = {
    loading: "contactLoading",
    missing: "contactMissing",
    failed: "contactFailed",
  } as const;
  return { ready: false, blocked: blocked[contact.status] };
}

// Names come from the stored contact and may hold right-to-left text, so each
// sits in its own <bdi>.
function storedContactLines(
  t: Translate,
  contact: CardContact,
  key: "contact" | "supplierLinked",
): ReactNode[] {
  if (contact.status !== "found")
    return [t(key === "contact" ? "contactUnknown" : "supplierUnknown")];
  const { name, city, taxIdEnd } = contact.contact;
  const lines: ReactNode[] = [
    name
      ? t.rich(key, { name, n: (chunks) => <bdi>{chunks}</bdi> })
      : t("contactUnnamed"),
  ];
  if (city || taxIdEnd) {
    lines.push(
      <>
        {city ? <bdi>{city}</bdi> : null}
        {city && taxIdEnd ? ", " : null}
        {taxIdEnd ? t("taxIdEnd", { end: taxIdEnd }) : null}
      </>,
    );
  }
  return lines;
}

/** A supplier that is only a name and a tax number the model was given. */
function unlinkedSupplierLines(t: Translate, data: Record<string, unknown>) {
  const name = asText(data.contactName);
  const vat = asText(data.contactVatNumber);
  const bdi = (chunks: ReactNode) => <bdi>{chunks}</bdi>;
  const lines: ReactNode[] = [];
  if (name) lines.push(t.rich("supplierNotLinked", { name, n: bdi }));
  if (vat) lines.push(t.rich("supplierVat", { value: vat, n: bdi }));
  return lines.length > 0 ? lines : [t("noSupplier")];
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
  const titleId = useId();
  const data = asRecord(input);
  const isInvoice = toolName === "createDraftInvoice";
  const linkedId =
    isInvoice || toolName === "createDraftExpense"
      ? asText(data.contactId)
      : "";
  // The name comes from the stored contact, never from what the model wrote.
  const needsContact = isInvoice || linkedId !== "";
  const contact = useCardContact(linkedId, loadContact);
  const { ready: contactReady, blocked } = approvalGate(contact, needsContact);
  const contactLines = (key: "contact" | "supplierLinked") =>
    storedContactLines(t, contact, key);

  const details: ReactNode[] = [];
  if (toolName === "createDraftExpense") {
    if (linkedId) {
      details.push(...contactLines("supplierLinked"));
    } else {
      details.push(...unlinkedSupplierLines(t, data));
    }
  } else if (toolName === "createDraftInvoice") {
    details.push(...contactLines("contact"));
  }

  const title =
    toolName === "createDraftExpense"
      ? t("createDraftExpense")
      : toolName === "createDraftInvoice"
        ? t("createDraftInvoice")
        : t("runTool", { tool: toolName });

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="rounded-2xl border border-warning/30 bg-warning/10 px-4 py-3"
    >
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("title")}
      </p>
      <p id={titleId} className="mt-2 text-sm font-medium text-on-surface">
        {title}
      </p>
      <ul className="mt-3 space-y-1 text-sm text-on-surface/70">
        {details.map((detail, index) => (
          <li key={index}>{detail}</li>
        ))}
      </ul>
      <DraftInputList toolName={toolName} input={input} />
      {needsContact && blocked ? (
        <p role="status" className="mt-3 text-sm text-warning">
          {t(blocked)}
        </p>
      ) : null}
      {needsContact && contact.status === "failed" ? (
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          onClick={contact.retry}
        >
          {t("retry")}
        </Button>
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
