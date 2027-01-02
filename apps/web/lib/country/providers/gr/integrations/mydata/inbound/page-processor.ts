// A record failing before any row is stored keeps the baseline `partial`, so
// the next run re-reads the window instead of losing it.

import { ZodError } from "zod";
import {
  isDamagedRow,
  storeDamagedRecord,
  OrgLockTimeoutError,
} from "@/lib/inbox";
import { addFailed, addIgnored, addRejected } from "./counts";
import type { MydataCursor } from "./cursor";
import {
  clearAttempt,
  isExhausted,
  noteReplay,
  recordAttempt,
} from "./cursor-advance";
import { IGNORE_REASON } from "./document-policy";
import {
  applyCancellation,
  CorrectionFailed,
  dispatchInvoice,
  failureCode,
  noteSourceFailure,
  isWaiting,
  findSourceRow,
  sourceForDirection,
  type RecordContext,
} from "./record-dispatch";
import type {
  ParsedCancellation,
  ParsedInvoice,
  RejectedRecord,
  RequestedDocPage,
} from "@opentab/country-gr/mydata";

export interface PageOutcome {
  cursor: MydataCursor;
  /** MARKs of every record and event on the page, including filtered ones. */
  marks: string[];
  /** A record had no usable MARK, or failed before it was stored. */
  partial: boolean;
}

/** Runs one record. `stored` tells whether a source row exists after a failure. */
async function guarded(
  ctx: RecordContext,
  state: PageOutcome,
  mark: string,
  run: () => Promise<void>,
  stored: () => Promise<boolean>,
  onFail?: (err: unknown) => Promise<void>,
  /** The MARK of the record, when `mark` is an event's. */
  record = mark,
): Promise<void> {
  if (isExhausted(state.cursor, mark)) {
    addFailed(ctx.counts, mark, "gave_up");
    return;
  }
  try {
    await run();
    state.cursor = clearAttempt(state.cursor, mark);
  } catch (err) {
    ctx.tried.add(record);
    // A busy turn: nothing is wrong with the record, so read it again.
    if (err instanceof OrgLockTimeoutError) {
      state.partial = true;
      await onFail?.(err);
      return;
    }
    // One that waits for a person is no failure: its row says why it is kept.
    if (isWaiting(err)) ctx.counts.unmatched++;
    else {
      state.cursor = recordAttempt(state.cursor, mark);
      addFailed(ctx.counts, mark, failureCode(err));
    }
    await onFail?.(err);
    // Nothing stored and still worth another try: do not move past it.
    if (
      !isExhausted(state.cursor, mark) &&
      (err instanceof CorrectionFailed || !(await stored().catch(() => false)))
    ) {
      state.partial = true;
    }
  }
}

/** An event with its own MARK, or a gap in the chain when it has none. */
function noteEventMark(state: PageOutcome, mark: string | undefined): void {
  if (mark) state.marks.push(mark);
  else state.partial = true;
}

/** A row for a document that could not be read, so the person sees it. */
async function keepDamaged(
  ctx: RecordContext,
  mark: string,
  issueDate: string | undefined,
): Promise<void> {
  if (ctx.dryRun) return;
  await storeDamagedRecord(ctx.orgId, {
    source: sourceForDirection(ctx.direction),
    externalRef: mark,
    direction: ctx.direction === "received" ? "purchase" : "sale",
    issueDate,
  });
}

/** One record the parser set aside: counted, and remembered for Sync now. */
async function noteRejected(
  ctx: RecordContext,
  state: PageOutcome,
  r: RejectedRecord,
): Promise<void> {
  // Issued before the start date: it would be skipped even if valid, so it
  // counts as before start, not as unreadable.
  if (r.issueDate && r.issueDate < ctx.startDate) {
    ctx.counts.beforeStart++;
    if (r.mark) state.marks.push(r.mark);
    return;
  }
  addRejected(ctx.counts, r.mark, r.paths[0] ?? r.list, r.reasons[0]);
  noteEventMark(state, r.mark ?? undefined);
  // Scheduled runs move past it; Sync now re-reads from `replayFrom`. Only
  // documents are stored, so only they can be lost.
  const isDocument = r.list === "invoices" || r.list === "cancelledInvoices";
  if (r.mark && isDocument) state.cursor = noteReplay(state.cursor, r.mark);
  if (r.mark && r.list === "invoices") {
    // It may correct a waiting record: that one is not booked as it was.
    ctx.tried.add(r.mark);
    await keepDamaged(ctx, r.mark, r.issueDate ?? undefined);
  }
}

export async function processPage(
  ctx: RecordContext,
  page: RequestedDocPage,
  cursor: MydataCursor,
): Promise<PageOutcome> {
  const state: PageOutcome = { cursor, marks: [], partial: false };
  const source = sourceForDirection(ctx.direction);

  const runCancellation = (event: ParsedCancellation) => {
    state.marks.push(event.cancellationMark);
    return guarded(
      ctx,
      state,
      event.cancellationMark,
      () => applyCancellation(ctx, event, state.cursor),
      async () => false,
      undefined,
      event.invoiceMark,
    );
  };

  // Page order must not matter: cancel earlier documents, then store and cancel
  // each one cancelled here, then the rest, so a resend cannot match it.
  const pageMarks = new Set(page.invoices.map((i) => i.mark));
  const cancelledHere = new Set(
    page.cancelledInvoices
      .filter((e) => pageMarks.has(e.invoiceMark))
      .map((e) => e.invoiceMark),
  );
  for (const event of page.cancelledInvoices) {
    if (!cancelledHere.has(event.invoiceMark)) await runCancellation(event);
  }
  const isCancelled = (i: ParsedInvoice) =>
    cancelledHere.has(i.mark) || !!i.cancelledByMark;
  const ordered = [
    ...page.invoices.filter(isCancelled),
    ...page.invoices.filter((i) => !isCancelled(i)),
  ];
  for (const invoice of ordered) {
    state.marks.push(invoice.mark);
    await guarded(
      ctx,
      state,
      invoice.mark,
      () => dispatchInvoice(ctx, invoice),
      async () => !!(await findSourceRow(ctx.orgId, source, invoice.mark)),
      async (err) => {
        // Its content was refused before a row was stored.
        if (err instanceof ZodError) {
          const { issueDate } = invoice.invoiceHeader;
          await keepDamaged(ctx, invoice.mark, issueDate);
        }
        // A row still damaged after any failure holds nothing of the record,
        // so Sync now must read it again.
        const row = await findSourceRow(ctx.orgId, source, invoice.mark);
        if (row && isDamagedRow(row)) {
          state.cursor = noteReplay(state.cursor, invoice.mark);
        }
        if (err instanceof OrgLockTimeoutError) return;
        await noteSourceFailure(ctx.orgId, source, invoice.mark, err);
      },
    );
    for (const event of page.cancelledInvoices) {
      if (event.invoiceMark === invoice.mark) await runCancellation(event);
    }
  }

  // These events are not used, so one without a MARK loses nothing and must
  // not hold the baseline. A rejected record below still does.
  for (const doc of page.incomeClassifications) {
    if (doc.classificationMark) state.marks.push(doc.classificationMark);
    addIgnored(ctx.counts, IGNORE_REASON.EVENT_NOT_USED);
  }
  for (const doc of page.expensesClassifications) {
    if (doc.classificationMark) state.marks.push(doc.classificationMark);
    addIgnored(ctx.counts, IGNORE_REASON.EVENT_NOT_USED);
  }
  for (const doc of page.paymentMethods) {
    if (doc.paymentMethodMark) state.marks.push(doc.paymentMethodMark);
    addIgnored(ctx.counts, IGNORE_REASON.EVENT_NOT_USED);
  }

  // Rejected by the parser: counted with MARK and schema path only.
  for (const r of page.rejected) await noteRejected(ctx, state, r);
  return state;
}
