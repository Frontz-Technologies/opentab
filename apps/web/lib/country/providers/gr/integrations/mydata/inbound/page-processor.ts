// Processes every record of one fetched page. One bad record never blocks the
// others: it is counted, its attempt is recorded, and the page goes on. A
// record that failed before any row was stored holds the baseline back
// (`partial`), so the next run reads the window again instead of losing it.

import { addFailed, addIgnored, addRejected } from "./counts";
import type { MydataCursor } from "./cursor";
import { clearAttempt, isExhausted, recordAttempt } from "./cursor-advance";
import { IGNORE_REASON } from "./document-policy";
import {
  applyCancellation,
  dispatchInvoice,
  failureCode,
  findSourceRow,
  sourceForDirection,
  type RecordContext,
} from "./record-dispatch";
import type { RequestedDocPage } from "./types";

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
): Promise<void> {
  if (isExhausted(state.cursor, mark)) {
    addFailed(ctx.counts, mark, "gave_up");
    return;
  }
  try {
    await run();
    state.cursor = clearAttempt(state.cursor, mark);
  } catch (err) {
    state.cursor = recordAttempt(state.cursor, mark);
    addFailed(ctx.counts, mark, failureCode(err));
    // Nothing stored and still worth another try: do not move past it.
    if (
      !isExhausted(state.cursor, mark) &&
      !(await stored().catch(() => false))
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

export async function processPage(
  ctx: RecordContext,
  page: RequestedDocPage,
  cursor: MydataCursor,
): Promise<PageOutcome> {
  const state: PageOutcome = { cursor, marks: [], partial: false };
  const source = sourceForDirection(ctx.direction);

  for (const invoice of page.invoices) {
    state.marks.push(invoice.mark);
    await guarded(
      ctx,
      state,
      invoice.mark,
      () => dispatchInvoice(ctx, invoice),
      async () => !!(await findSourceRow(ctx.orgId, source, invoice.mark)),
    );
  }

  // After the invoices, so a cancellation on the same page finds its target.
  for (const event of page.cancelledInvoices) {
    state.marks.push(event.cancellationMark);
    await guarded(
      ctx,
      state,
      event.cancellationMark,
      () => applyCancellation(ctx, event, state.cursor),
      async () => false,
    );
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
  for (const r of page.rejected) {
    addRejected(ctx.counts, r.mark, r.paths[0] ?? r.list);
    noteEventMark(state, r.mark ?? undefined);
  }
  return state;
}
