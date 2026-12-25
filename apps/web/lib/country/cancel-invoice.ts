import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { targetWhere } from "./submission-target";
import { getCountryProvider } from "@/lib/country";
import {
  isDirectSubmissionEnabled,
  CANCEL_FAILED_CODE,
  CANCEL_UNSUPPORTED_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  NO_CREDENTIALS_CODE,
} from "@/lib/config";
import { createLogger } from "@/lib/logging";
import { refuseExternalCancel } from "./external-invoice-refusal";
import { loadCredentials } from "./load-credentials";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-submit");

interface OrgContext {
  id: string;
  taxId: string | null;
  countryCode: string | null;
}

type CancelTarget = { invoiceId: string } | { documentId: string };

export function cancelOnPlugins(
  db: Db,
  invoiceId: string,
  orgCtx: OrgContext,
): Promise<SubmitInvoiceResult[]> {
  return cancelOnTarget(db, { invoiceId }, orgCtx);
}

/** Cancels an issued document at every integration that holds a confirmed copy. Invoices only: a credit note is never cancelled at the tax system. */
export function cancelDocument(
  db: Db,
  documentId: string,
  orgCtx: OrgContext,
): Promise<SubmitInvoiceResult[]> {
  return cancelOnTarget(db, { documentId }, orgCtx);
}

async function cancelOnTarget(
  db: Db,
  target: CancelTarget,
  orgCtx: OrgContext,
): Promise<SubmitInvoiceResult[]> {
  const refusal = await refuseExternalCancel(target, orgCtx.id);
  if (refusal) return refusal;
  const provider = getCountryProvider(orgCtx.countryCode);
  if (provider.integrations.length === 0) return [];
  if (!isDirectSubmissionEnabled()) {
    return [
      {
        kind: "unknown",
        ok: false,
        errorCode: DIRECT_SUBMISSION_DISABLED_CODE,
        error: "Direct submission is turned off",
      },
    ];
  }
  const results: SubmitInvoiceResult[] = [];

  for (const integration of provider.integrations) {
    const [latest] = await db
      .select()
      .from(countryIntegrationSubmissions)
      .where(
        and(
          eq(countryIntegrationSubmissions.orgId, orgCtx.id),
          eq(countryIntegrationSubmissions.countryCode, provider.code),
          eq(countryIntegrationSubmissions.kind, integration.kind),
          targetWhere(target),
          eq(
            countryIntegrationSubmissions.status,
            COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
          ),
        ),
      )
      .orderBy(desc(countryIntegrationSubmissions.createdAt))
      .limit(1);

    if (!latest?.externalId) continue;

    if (!integration.cancel) {
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: latest.id,
        errorCode: CANCEL_UNSUPPORTED_CODE,
        error: "The integration cannot cancel",
      });
      continue;
    }

    const cred = await loadCredentials(
      db,
      orgCtx.id,
      provider.code,
      integration.kind,
    );
    if (!cred) {
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: latest.id,
        errorCode: NO_CREDENTIALS_CODE,
        error: "No active credentials",
      });
      continue;
    }

    const ctx = {
      ...target,
      orgId: orgCtx.id,
      countryCode: provider.code,
      kind: integration.kind,
      externalId: latest.externalId,
    };
    const done = log.time("cancel");

    let result;
    try {
      result = await integration.cancel({
        externalId: latest.externalId,
        orgId: orgCtx.id,
        credentials: cred.configJson,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Cancel threw";
      done("cancel threw", { ...ctx, errorMessage });
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: latest.id,
        error: errorMessage,
        errorCode: CANCEL_FAILED_CODE,
      });
      continue;
    }

    done("cancel finished", { ...ctx, ok: result.ok });

    if (result.ok) {
      await db
        .update(countryIntegrationSubmissions)
        .set({
          status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CANCELLED,
          responseJson: result.responsePayload ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(countryIntegrationSubmissions.id, latest.id),
            eq(countryIntegrationSubmissions.orgId, orgCtx.id),
          ),
        );
    }

    results.push({
      kind: integration.kind,
      ok: result.ok,
      submissionId: latest.id,
      error: result.errorMessage,
      errorCode: result.ok ? undefined : CANCEL_FAILED_CODE,
    });
  }

  return results;
}
