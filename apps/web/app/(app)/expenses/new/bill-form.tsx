"use client";

import { useRef } from "react";
import {
  otherTaxFigures,
  purchaseErrorKey,
  recordedTotal,
} from "@/lib/invoicing/client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ExpenseCategory, ExpenseGroup } from "@opentab/db/schema";
import { DocumentOutcomeNotice } from "@/components/documents/outcome-notice";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ContactWithVat as Contact } from "@/lib/contacts";
import { ALERT } from "@/app/(app)/documents/sale-detail-parts";
import { LongText } from "../../invoices/new/sale-form-parts";
import { CreditBillCard, type CreditTarget } from "./credit-bill-card";
import { DetailsCard, type PaidOnMode } from "./details-card";
import { ExpenseMatchPanel } from "./expense-match-panel";
import { type BillFields, type BillStored, toValues } from "./form-values";
import { LinesCard } from "./lines-card";
import { LockedNote } from "./locked-note";
import { ReceiptCard } from "./receipt-card";
import { RecordedLinesCard } from "./recorded-lines-card";
import { SupplierCard } from "./supplier-card";
import { useBillForm, type BillFormState } from "./use-bill-form";
import type { BillEdit } from "./use-bill-save";

export interface BillFormProps {
  contacts: Contact[];
  groups: ExpenseGroup[];
  categories: ExpenseCategory[];
  baseCurrency: string;
  defaultTaxRate: string;
  orgCountryCode?: string | null;
  aiExtractionAvailable?: boolean;
  /** The fields the form opens with. */
  initial: BillFields;
  stored: BillStored;
  /** Absent: a new expense. */
  edit?: Omit<BillEdit, "opened"> & {
    paidOnMode: PaidOnMode;
    /** The total is what a tax authority's record states. */
    locked: boolean;
    /** The received record shows another amount and waits in To do. */
    mismatch?: boolean;
  };
  /** A new supplier credit instead of a bill. */
  credit?: { bills: CreditTarget[]; billId?: string };
  /** The bill of a file that waits in the inbox. */
  inbox?: {
    id: string;
    /** The total of a half-read file, to be checked. */
    checkTotal: string | null;
  };
  /** "Paid on <date>?", for a receipt that shows no proof of payment. */
  /** `today` of the organisation: no payment is offered for a day after it. */
  ask?: { quote: string | null; today: string };
}

/** The panel of an expense the user has already: found on a read receipt, or on save. */
function MatchPanel({
  form,
  upload,
}: {
  form: BillFormState;
  upload: boolean;
}) {
  const router = useRouter();
  const { receipt, saving, fields } = form;
  const match = upload ? receipt.match?.match : saving.matchFor(fields);
  if (!match) return null;
  return (
    <ExpenseMatchPanel
      mode={upload ? "upload" : "typed"}
      match={match}
      fromReceipt={upload ? receipt.match?.fromReceipt : undefined}
      hasFile={!!receipt.file}
      busy={saving.busy}
      error={upload || !receipt.match ? saving.addError : null}
      onOpen={(item) =>
        router.push(item.type === "expense" ? `/expenses/${item.id}` : "/inbox")
      }
      onAddFile={saving.addFile}
      onSeparate={
        upload
          ? () => saving.chooseSeparate(receipt.useAsNew())
          : () => form.submit(true)
      }
    />
  );
}

function Texts({ form }: { form: BillFormState }) {
  const t = useTranslations("expenses");
  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <LongText
        id="bill-description"
        label={t("description")}
        placeholder=""
        value={form.fields.description}
        onChange={(description) => {
          form.receipt.release("description");
          form.patch({ description });
        }}
      />
      <LongText
        id="bill-notes"
        label={t("notes")}
        placeholder=""
        value={form.fields.internalNotes}
        onChange={(internalNotes) => form.patch({ internalNotes })}
      />
    </div>
  );
}

/** The expense that has the purchase of an inbox file already. */
function Booked({ form }: { form: BillFormState }) {
  const t = useTranslations("expenses");
  const tErrors = useTranslations("saleErrors");
  const { bookedFor, busy, addError, linkFile } = form.saving;
  const booked = bookedFor(form.fields);
  if (!booked) return null;
  const which = [
    booked.number,
    booked.date,
    booked.total && `${booked.total} ${booked.currency}`,
  ].filter(Boolean);
  return (
    <div
      role="alert"
      data-testid="inbox-booked"
      className="bg-surface-container rounded-xl p-6 space-y-3"
    >
      <p className="text-sm font-medium text-on-surface">
        {booked.own ? tErrors("inboxBooked") : t("inbox.booked")}
      </p>
      {which.length > 0 && (
        <p className="text-sm text-on-surface-variant">{which.join(" · ")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Link
          href={`/expenses/${booked.id}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t("match.openIt")}
        </Link>
        {/* `own`: the item itself is booked, its file with it. */}
        {!booked.own && (
          <>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => linkFile(booked.id)}
            >
              {t("match.addFile")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => form.submit(true)}
            >
              {t("match.separate")}
            </Button>
          </>
        )}
      </div>
      {addError && <p className="text-xs text-error">{addError}</p>}
    </div>
  );
}

/** What the save answered, then Cancel and Save. */
function Actions({ form, backTo }: { form: BillFormState; backTo: string }) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tForm = useTranslations("saleForm");
  const router = useRouter();
  const { saving, receipt } = form;
  const uploadingText = receipt.uploading ? t("uploading") : t("save");
  return (
    <>
      {saving.outcome && (
        <DocumentOutcomeNotice
          outcome={saving.outcome}
          path="/expenses"
          currencyCode={form.fields.currencyCode}
          keyOf={purchaseErrorKey}
          texts={{
            lost: tForm("lostAnswerExpense"),
            kept: tForm("firstContentKeptExpense"),
            open: tForm("openExpense"),
            refusedLink: tForm("openExpense"),
          }}
        />
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {/* A link, so typed work is asked about before it is lost. */}
        <Link
          href={backTo}
          className={buttonVariants({
            variant: "outline",
            className: "w-full sm:w-auto",
          })}
        >
          {tCommon("cancel")}
        </Link>
        <Button
          type="button"
          className="w-full sm:w-auto"
          onClick={() => form.submit()}
          disabled={saving.busy || receipt.uploading}
          data-testid="expense-save"
        >
          {saving.pending ? t("saving") : uploadingText}
        </Button>
      </div>
    </>
  );
}

/** Lines typed and computed, or the document's own amounts to correct. */
function Lines({ form, props }: { form: BillFormState; props: BillFormProps }) {
  const { fields, patch, problems, shown } = form;
  const values = toValues(
    fields,
    props.stored,
    { attemptId: "" },
    props.baseCurrency,
  );
  if (props.stored.recorded) {
    return (
      <RecordedLinesCard
        fields={fields}
        patch={patch}
        errors={shown ? problems.recorded : new Set()}
        total={recordedTotal(values)}
      />
    );
  }
  return (
    <LinesCard
      fields={fields}
      patch={patch}
      receipt={form.receipt}
      defaultTaxRate={props.defaultTaxRate}
      totals={problems.figures.totals}
      lineErrors={shown ? problems.lines : null}
      itemRequired={shown && problems.noLines}
      onInclusive={form.changeInclusive}
      otherTaxes={otherTaxFigures(values)}
    />
  );
}

/** The total of a half-read file is filled in, to be checked. */
function CheckTotal({ total }: { total?: string | null }) {
  const t = useTranslations("expenses.inbox");
  if (!total) return null;
  return (
    <p role="status" className={ALERT}>
      {t("checkTotal", { total })}
    </p>
  );
}

/** Where Cancel goes: nothing is changed by it. */
function backTo({ edit, inbox }: BillFormProps) {
  if (edit) return `/expenses/${edit.id}`;
  return inbox ? "/inbox" : "/expenses";
}

/** The form of an expense: new, edit, and a supplier credit. */
export function BillForm(props: BillFormProps) {
  const { contacts, categories, groups, baseCurrency, edit, credit } = props;
  const t = useTranslations("expenses");
  const root = useRef<HTMLDivElement>(null);
  const form = useBillForm(props, root);
  const { fields, patch, receipt, problems, shown } = form;
  const unnamed = !credit && !fields.contactId && !fields.supplierName.trim();
  const hint = fields.paidOn ? "savedWithoutSupplier" : "supplierNeeded";

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      <UnsavedChangesGuard isDirty={form.dirty} />
      <CheckTotal total={props.inbox?.checkTotal} />
      {!edit && !props.inbox && (
        <ReceiptCard
          receipt={receipt}
          reading={!!props.aiExtractionAvailable}
          busy={form.saving.busy}
        />
      )}
      <MatchPanel form={form} upload />
      {form.error && (
        <div
          role="alert"
          className="bg-error/10 text-error rounded-lg p-3 text-sm"
        >
          {form.error}
        </div>
      )}
      {edit?.locked && <LockedNote mismatch={edit.mismatch} />}
      {credit && (
        <CreditBillCard
          bills={credit.bills}
          value={form.billId}
          onPick={form.pickBill}
        />
      )}
      <SupplierCard
        fields={fields}
        patch={patch}
        contacts={contacts}
        receipt={receipt}
        orgCountryCode={props.orgCountryCode}
        followCurrency={form.followCurrency}
        error={shown ? problems.supplier : undefined}
        hint={unnamed ? t(hint) : undefined}
      />
      <DetailsCard
        fields={fields}
        patch={patch}
        receipt={receipt}
        categories={categories}
        groups={groups}
        baseCurrency={baseCurrency}
        paidOnMode={credit ? "none" : (edit?.paidOnMode ?? "field")}
        ask={props.ask}
        locked={!!edit?.locked}
        errors={{
          date: shown ? problems.date : undefined,
          rate: shown ? problems.rate : undefined,
        }}
        rateTouched={form.rateTouched}
        onCurrency={form.changeCurrency}
        onRateFill={form.fillRate}
        onRateType={form.typeRate}
        onDate={form.changeDate}
      />
      <Lines form={form} props={props} />
      <Texts form={form} />
      <RequiredFieldsHint />
      <MatchPanel form={form} upload={false} />
      <Booked form={form} />
      <Actions form={form} backTo={backTo(props)} />
    </div>
  );
}
