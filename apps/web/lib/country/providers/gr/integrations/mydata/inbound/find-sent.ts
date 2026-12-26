import type { FindSentResult } from "@opentab/country-kit";
import { createLogger } from "@/lib/logging";
import type { MyDataConfig } from "@opentab/country-gr/mydata";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { iteratePages } from "@opentab/country-gr/mydata";
import { mydataTransport } from "../transport";
import type { RequestedDocPage } from "@opentab/country-gr/mydata";

const log = createLogger("mydata-find-sent");

const MAX_PAGES = 10;
/** After this long the check gives up rather than keep the user waiting. */
const MAX_CHECK_MS = 2 * 60_000;

/** What the invoice looked like when it was sent. */
export interface ExpectedSent {
  series: string;
  aa: string;
  /** `YYYY-MM-DD`. */
  issueDate: string;
  invoiceType: string;
  issuerVatNumber: string;
  total: string;
}

/** An amount without trailing zeros ("124.00" and "124" are the same), compared as text. */
const plain = (v = "") => (v.includes(".") ? v.replace(/\.?0+$/, "") : v);

/** Same type and the same total. */
const sameKind = (inv: RequestedDocPage["invoices"][number], e: ExpectedSent) =>
  inv.invoiceHeader.invoiceType === e.invoiceType &&
  plain(inv.invoiceSummary?.totalGrossValue) === plain(e.total);

/**
 * Pure. found: a record matches series, number, date, type, issuer VAT and
 * total and is not cancelled (smallest MARK wins). not_found: no match and every
 * page read cleanly. Anything else, including the same number with another type
 * or total, or a cancelled record, is unknown.
 */
export function matchSent(
  pages: RequestedDocPage[],
  expected: ExpectedSent,
): FindSentResult {
  let best: { mark: string; qrUrl?: string } | null = null;
  let differs = false;

  for (const page of pages) {
    for (const inv of page.invoices) {
      const h = inv.invoiceHeader;
      if (
        h.series.trim() !== expected.series ||
        h.aa.trim() !== expected.aa ||
        h.issueDate !== expected.issueDate
      ) {
        continue;
      }
      if (inv.issuer && inv.issuer.vatNumber !== expected.issuerVatNumber) {
        continue;
      }
      // A record cancelled at the source is no copy that counts: a person decides.
      if (inv.cancelledByMark || !sameKind(inv, expected)) {
        differs = true;
        continue;
      }
      if (best === null || BigInt(inv.mark) < BigInt(best.mark)) {
        best = { mark: inv.mark, qrUrl: inv.qrCodeUrl };
      }
    }
  }

  if (best) {
    return {
      state: "found",
      externalId: best.mark,
      ...(best.qrUrl ? { qrUrl: best.qrUrl } : {}),
    };
  }
  const last = pages[pages.length - 1];
  const incomplete =
    !last ||
    last.continuation !== null ||
    pages.some((p) => p.rejected.some((r) => r.list === "invoices"));
  // Another type or total once every page was read, or more pages than a check reads: the same answer every time.
  const allRead = last?.continuation === null;
  if (allRead ? differs : pages.length >= MAX_PAGES)
    return { state: "unknown", stuck: true };
  return incomplete ? { state: "unknown" } : { state: "not_found" };
}

/** Asks myDATA for the invoices sent on the issue date and matches them. */
export async function findSentInvoice(
  config: MyDataConfig,
  expected: ExpectedSent,
  now: () => number = Date.now,
): Promise<FindSentResult> {
  const started = now();
  const pages: RequestedDocPage[] = [];
  try {
    const query = {
      mark: "0",
      dateFrom: expected.issueDate,
      dateTo: expected.issueDate,
    };
    for await (const page of iteratePages(
      mydataTransport,
      config,
      "RequestTransmittedDocs",
      query,
      { maxPages: MAX_PAGES },
    )) {
      pages.push(page);
      if (page.continuation && now() - started > MAX_CHECK_MS) break;
    }
  } catch (err) {
    // Codes only: never the reply, the keys or the MARKs.
    log.warn("find sent failed", {
      code: err instanceof MydataInboundError ? err.code : "unexpected",
    });
    const partial = matchSent(pages, expected);
    return partial.state === "found" ? partial : { state: "unknown" };
  }
  return matchSent(pages, expected);
}

/**
 * True when myDATA lists the invoice with this MARK as cancelled. A cancel that
 * was refused may mean an earlier try already got through, so a refusal asks
 * here before the copy goes back to confirmed. Any doubt is false.
 */
export async function isCancelledAt(
  config: MyDataConfig,
  mark: string,
): Promise<boolean> {
  if (!/^\d{1,19}$/.test(mark) || mark === "0") return false;
  try {
    // Whether `maxMark` is inclusive is not documented: ask one either side, keep only the exact mark.
    const query = {
      mark: String(BigInt(mark) - BigInt(1)),
      maxMark: String(BigInt(mark) + BigInt(1)),
    };
    for await (const page of iteratePages(
      mydataTransport,
      config,
      "RequestTransmittedDocs",
      query,
      { maxPages: 1 },
    )) {
      return page.invoices.some((i) => i.mark === mark && !!i.cancelledByMark);
    }
  } catch (err) {
    log.warn("cancel check failed", {
      code: err instanceof MydataInboundError ? err.code : "unexpected",
    });
  }
  return false;
}
