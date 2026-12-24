import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import {
  invoices,
  invoiceItems,
  countryIntegrationCredentials,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, asc, desc, eq } from "drizzle-orm";
import { getCountryProvider } from "@/lib/country";
import {
  isDirectSubmissionEnabled,
  CANCEL_FAILED_CODE,
  CANCEL_UNSUPPORTED_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  NO_CREDENTIALS_CODE,
} from "@/lib/config";
import type {
  Integration,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";
import { createLogger } from "@/lib/logging";
import { refuseExternalCancel } from "./external-invoice-refusal";
import {
  loadContactLocation,
  type ContactLocation,
} from "@/lib/country/contact-location";
import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { NO_ERROR, openAttempt, refuseIfConfirmed } from "./retry-check";
import { persistPreflightFailure } from "./preflight-failure";

export { persistPreflightFailure };

const log = createLogger("country-submit");

export interface SubmitInvoiceResult {
  kind: string;
  ok: boolean;
  submissionId?: string;
  externalId?: string;
  error?: string;
  errorCode?: string;
}

interface OrgContext {
  id: string;
  taxId: string | null;
  countryCode: string | null;
}

async function loadCredentials(
  orgId: string,
  countryCode: string,
  kind: string,
) {
  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, orgId),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, kind),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  return cred;
}

function buildInput(
  orgCtx: OrgContext,
  invoice: typeof invoices.$inferSelect,
  items: (typeof invoiceItems.$inferSelect)[],
  contact: ContactLocation,
  credentials: unknown,
): IntegrationInvoiceInput {
  // submit-invoice runs after assignDocumentNumber, so a null number means
  // mis-ordered callers; guard instead of crashing.
  if (invoice.invoiceNumber === null) {
    throw new Error(
      `submit-invoice: invoice ${invoice.id} has no number — cannot submit to plugins`,
    );
  }

  return {
    orgId: orgCtx.id,
    orgTaxId: orgCtx.taxId,
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      currencyCode: invoice.currencyCode,
      subtotal: invoice.subtotal,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      contactVatNumber: invoice.contactVatNumber,
      contactName: invoice.contactName,
      contactCountryCode: contact.countryCode,
      contactPostalCode: contact.postalCode,
      contactCity: contact.city,
    },
    items: items.map((item) => ({
      id: item.id,
      sortOrder: item.sortOrder,
      lineTotal: item.lineTotal,
      taxRate: item.taxRate,
      taxAmount: item.taxAmount,
      unit: item.unit,
    })),
    credentials,
  };
}

export async function submitInvoiceThroughPlugins(
  invoiceId: string,
  orgCtx: OrgContext,
  userId: string | null = null,
): Promise<SubmitInvoiceResult[]> {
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

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgCtx.id)));
  if (!invoice) {
    log.warn("submit: invoice not found", { invoiceId, orgId: orgCtx.id });
    return [{ kind: "unknown", ok: false, error: "Invoice not found" }];
  }

  // Invoices received from another system were never issued by this org,
  // so they must not be submitted to a country integration.
  if (invoice.origin === "external") {
    log.warn("submit: refusing external invoice", {
      invoiceId,
      orgId: orgCtx.id,
    });
    return [
      {
        kind: "unknown",
        ok: false,
        errorCode: "EXTERNAL_INVOICE",
        error: "External invoices cannot be submitted",
      },
    ];
  }

  const items = await db
    .select()
    .from(invoiceItems)
    .where(eq(invoiceItems.invoiceId, invoiceId))
    .orderBy(asc(invoiceItems.sortOrder));

  const contact = await loadContactLocation(orgCtx.id, invoice.contactId);

  const results: SubmitInvoiceResult[] = [];

  for (const integration of provider.integrations) {
    if (!integration.submit) continue;

    const ctx = {
      invoiceId,
      orgId: orgCtx.id,
      countryCode: provider.code,
      kind: integration.kind,
    };

    let credentials: unknown = undefined;
    let credId: string | undefined;
    if (integration.requiresCredentials !== false) {
      const cred = await loadCredentials(
        orgCtx.id,
        provider.code,
        integration.kind,
      );
      if (!cred) {
        log.info("submit: skipping — no credentials configured", ctx);
        results.push({
          kind: integration.kind,
          ok: false,
          error: `No ${integration.label} credentials`,
        });
        continue;
      }
      credentials = cred.configJson;
      credId = cred.id;
    }

    const refused = await refuseIfConfirmed(
      orgCtx.id,
      invoiceId,
      integration.kind,
    );
    if (refused) {
      results.push(refused);
      continue;
    }

    if (integration.validate) {
      let validation;
      try {
        validation = await integration.validate(
          buildInput(orgCtx, invoice, items, contact, credentials),
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Validation threw";
        log.error("submit: validate() threw", { ...ctx, errorMessage });
        await persistPreflightFailure({
          ...ctx,
          errorMessage: `validate threw: ${errorMessage}`,
        });
        results.push({
          kind: integration.kind,
          ok: false,
          error: errorMessage,
        });
        continue;
      }
      if (!validation.ok) {
        const errorMessage =
          validation.errors?.join("; ") ?? "Validation failed";
        log.info("submit: preflight rejected", { ...ctx, errorMessage });
        const { id: submissionId } = await persistPreflightFailure({
          ...ctx,
          errorMessage,
        });
        results.push({
          kind: integration.kind,
          ok: false,
          submissionId,
          error: errorMessage,
        });
        continue;
      }
    }

    // Opens the attempt row. An integration that can look a document up asks
    // first when the last attempt may have reached the authority.
    const opened = await openAttempt({
      integration,
      input: buildInput(orgCtx, invoice, items, contact, credentials),
      ...ctx,
      credId,
      userId,
      record: recordActivity,
    });
    if (opened.done) {
      results.push(opened.done);
      continue;
    }
    const submission = { id: opened.submissionId };

    // Only myDATA has activity types; the kind check keeps ACTIVITY_TYPE a
    // closed union.
    if (integration.kind === "mydata") {
      await recordActivity({
        orgId: orgCtx.id,
        entityType: ENTITY_TYPE.INVOICE,
        entityId: invoiceId,
        userId,
        type: ACTIVITY_TYPE.MYDATA_SUBMITTED,
        payload: { kind: integration.kind, submissionId: submission.id },
      });
    }

    const done = log.time("submit");
    let result;
    try {
      result = await integration.submit(
        buildInput(orgCtx, invoice, items, contact, credentials),
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Submit threw";
      done("submit threw", {
        ...ctx,
        submissionId: submission.id,
        errorMessage,
      });
      await db
        .update(countryIntegrationSubmissions)
        .set({
          status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
          errorMessage,
          attemptCount: 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(countryIntegrationSubmissions.id, submission.id),
            eq(countryIntegrationSubmissions.orgId, orgCtx.id),
          ),
        );
      if (integration.kind === "mydata") {
        await recordActivity({
          orgId: orgCtx.id,
          entityType: ENTITY_TYPE.INVOICE,
          entityId: invoiceId,
          userId,
          type: ACTIVITY_TYPE.MYDATA_FAILED,
          payload: {
            kind: integration.kind,
            submissionId: submission.id,
            errorMessage,
          },
        });
      }
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: submission.id,
        error: errorMessage,
      });
      continue;
    }

    done("submit finished", {
      ...ctx,
      submissionId: submission.id,
      ok: result.ok,
      ...(result.externalId ? { externalId: result.externalId } : {}),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    });

    if (result.ok) {
      await db
        .update(countryIntegrationSubmissions)
        .set({
          status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
          externalId: result.externalId,
          qrUrl: result.qrUrl,
          requestJson: result.requestPayload ?? null,
          responseJson: result.responsePayload ?? null,
          ...NO_ERROR,
          attemptCount: 1,
          submittedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(countryIntegrationSubmissions.id, submission.id),
            eq(countryIntegrationSubmissions.orgId, orgCtx.id),
          ),
        );
      if (credId) {
        await db
          .update(countryIntegrationCredentials)
          .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(countryIntegrationCredentials.id, credId),
              eq(countryIntegrationCredentials.orgId, orgCtx.id),
            ),
          );
      }
      if (integration.kind === "mydata") {
        await recordActivity({
          orgId: orgCtx.id,
          entityType: ENTITY_TYPE.INVOICE,
          entityId: invoiceId,
          userId,
          type: ACTIVITY_TYPE.MYDATA_CONFIRMED,
          payload: {
            kind: integration.kind,
            submissionId: submission.id,
            externalId: result.externalId,
          },
        });
      }
    } else {
      await db
        .update(countryIntegrationSubmissions)
        .set({
          status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          requestJson: result.requestPayload ?? null,
          responseJson: result.responsePayload ?? null,
          attemptCount: 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(countryIntegrationSubmissions.id, submission.id),
            eq(countryIntegrationSubmissions.orgId, orgCtx.id),
          ),
        );
      if (integration.kind === "mydata") {
        await recordActivity({
          orgId: orgCtx.id,
          entityType: ENTITY_TYPE.INVOICE,
          entityId: invoiceId,
          userId,
          type: ACTIVITY_TYPE.MYDATA_FAILED,
          payload: {
            kind: integration.kind,
            submissionId: submission.id,
            errorCode: result.errorCode,
            errorMessage: result.errorMessage,
          },
        });
      }
    }

    results.push({
      kind: integration.kind,
      ok: result.ok,
      submissionId: submission.id,
      externalId: result.externalId,
      error: result.errorMessage,
      errorCode: result.errorCode,
    });
  }

  return results;
}

export async function cancelInvoiceOnPlugins(
  invoiceId: string,
  orgCtx: OrgContext,
): Promise<SubmitInvoiceResult[]> {
  const refusal = await refuseExternalCancel(invoiceId, orgCtx.id);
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
          eq(countryIntegrationSubmissions.invoiceId, invoiceId),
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
      invoiceId,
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
