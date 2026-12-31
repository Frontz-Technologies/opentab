"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { getContactForCard } from "@/app/(app)/contacts/actions";
import { previewDraftForCard } from "@/app/(app)/invoices/draft-card-actions";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatNumber, formatRate } from "@/lib/currency";
import type { NumberFormat } from "@/lib/validation/money";
import { DraftInputList, Seen } from "./draft-input-list";
import {
  useDraftPreview,
  type DraftFigures,
  type LoadDraft,
} from "./use-draft-preview";
import { useCardContact, type LoadContact } from "./use-card-contact";

type AiConfirmationProps = {
  toolName: string;
  input: unknown;
  disabled?: boolean;
  onRespond: (approved: boolean) => void;
  /** Reads the stored contact; tests pass a stub. */
  loadContact?: LoadContact;
  /** Reads what would be saved; tests pass a stub. */
  loadDraft?: LoadDraft;
};

const loadFromServer: LoadContact = getContactForCard;
const previewFromServer: LoadDraft = previewDraftForCard;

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
function storedContactLines(t: Translate, contact: CardContact): ReactNode[] {
  if (contact.status !== "found") return [t("contactUnknown")];
  const { name, city, taxIdEnd } = contact.contact;
  const lines: ReactNode[] = [
    name
      ? t.rich("contact", { name, n: (chunks) => <Seen>{chunks}</Seen> })
      : t("contactUnnamed"),
  ];
  if (city || taxIdEnd) {
    lines.push(
      <>
        {city ? <Seen>{city}</Seen> : null}
        {city && taxIdEnd ? ", " : null}
        {taxIdEnd ? t("taxIdEnd", { end: taxIdEnd }) : null}
      </>,
    );
  }
  return lines;
}

/** What the save fills in: the due date the input left out, the rate and the totals. */
function figureLines(
  t: Translate,
  figures: DraftFigures,
  input: Record<string, unknown>,
  numberFormat: NumberFormat,
): string[] {
  const { dueDate, currency, baseCurrency, exchangeRate } = figures;
  const money = (v: string) =>
    `${formatNumber(Number(v), numberFormat)} ${currency}`;
  return [
    ...(dueDate && !input.dueDate ? [t("dueDate", { date: dueDate })] : []),
    ...(currency === baseCurrency
      ? []
      : [
          t("exchangeRate", {
            currency,
            rate: formatRate(exchangeRate, numberFormat),
            base: baseCurrency,
          }),
        ]),
    t("netTotal", { amount: money(figures.netTotal) }),
    t("vatTotal", { amount: money(figures.vatTotal) }),
    t("total", { amount: money(figures.total) }),
  ];
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="mt-3 text-sm text-warning">
      {children}
    </p>
  );
}

function Retry({ onClick }: { onClick: () => void }) {
  const t = useTranslations("ai.approval");
  return (
    <Button type="button" variant="outline" className="mt-3" onClick={onClick}>
      {t("retry")}
    </Button>
  );
}

/** What an invoice draft will save, or why Approve is still off. */
function InvoiceState({
  contact,
  draft,
  input,
  blocked,
}: {
  contact: CardContact;
  draft: ReturnType<typeof useDraftPreview>;
  input: Record<string, unknown>;
  blocked: ReturnType<typeof approvalGate>["blocked"];
}) {
  const t = useTranslations("ai.approval");
  const numberFormat = useNumberFormat();
  // The totals wait for a contact that can be checked.
  const waiting = !blocked && draft.status !== "found";
  return (
    <>
      {draft.status === "found" ? (
        <ul className="mt-3 space-y-1 text-sm font-medium text-on-surface">
          {figureLines(t, draft.figures, input, numberFormat).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {waiting ? (
        <Notice>
          {t(draft.status === "failed" ? "totalsFailed" : "totalsLoading")}
        </Notice>
      ) : null}
      {draft.status === "failed" ? <Retry onClick={draft.retry} /> : null}
      {blocked ? <Notice>{t(blocked)}</Notice> : null}
      {contact.status === "failed" ? <Retry onClick={contact.retry} /> : null}
    </>
  );
}

/** Approve and reject card for a write tool call the SDK paused. */
export function AiConfirmation({
  toolName,
  input,
  disabled = false,
  onRespond,
  loadContact = loadFromServer,
  loadDraft = previewFromServer,
}: AiConfirmationProps) {
  const t = useTranslations("ai.approval");
  const titleId = useId();
  const data = asRecord(input);
  const isInvoice = toolName === "createDraftInvoice";
  // The name comes from the stored contact, never from what the model wrote.
  const contact = useCardContact(
    isInvoice ? asText(data.contactId) : "",
    loadContact,
  );
  const { ready: contactReady, blocked } = approvalGate(contact, isInvoice);
  const draft = useDraftPreview(isInvoice ? input : null, loadDraft);
  const ready = contactReady && (!isInvoice || draft.status === "found");
  const details = isInvoice ? storedContactLines(t, contact) : [];

  const title = isInvoice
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
      {isInvoice ? (
        <InvoiceState
          contact={contact}
          draft={draft}
          input={data}
          blocked={blocked}
        />
      ) : null}
      <div className="mt-4 flex gap-3">
        <Button
          type="button"
          disabled={disabled || !ready}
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
