import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import {
  invoices,
  invoiceItems,
  countryIntegrationCredentials,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { getCountryProvider } from "@/lib/country";
import {
  isDirectSubmissionEnabled,
  DIRECT_SUBMISSION_DISABLED_CODE,
} from "@/lib/config";
import type {
  Integration,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";
import { createLogger } from "@/lib/logging";
import { loadCredentials } from "./load-credentials";
import { cancelOnPlugins } from "./cancel-invoice";
import {
  loadContactLocation,
  type ContactLocation,
} from "@/lib/country/contact-location";
import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import {
  NO_ERROR,
  UNSENDABLE_INVOICE_STATUSES,
  notSendableResult,
  openAttempt,
  requestWithIssuer,
  sentIssuerOf,
  refuseIfConfirmed,
  runOnSharedDb,
} from "./retry-check";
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

  // Hiding Retry is a convenience; the server decides.
  if (UNSENDABLE_INVOICE_STATUSES.includes(invoice.status)) {
    return [notSendableResult("unknown")];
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
        db,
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
      runOnSharedDb,
      orgCtx.id,
      { invoiceId },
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
    const issuer = sentIssuerOf(
      orgCtx.taxId,
      orgCtx.countryCode,
      integration,
      credentials,
    );
    const opened = await openAttempt({
      integration,
      input: buildInput(orgCtx, invoice, items, contact, credentials),
      run: runOnSharedDb,
      orgId: ctx.orgId,
      countryCode: ctx.countryCode,
      target: { invoiceId },
      credId,
      userId,
      issuer,
      record: (tx, entry) => recordActivity(entry, tx),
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
          requestJson: requestWithIssuer(result.requestPayload, issuer),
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
          requestJson: requestWithIssuer(result.requestPayload, issuer),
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

export function cancelInvoiceOnPlugins(
  invoiceId: string,
  orgCtx: OrgContext,
): Promise<SubmitInvoiceResult[]> {
  return cancelOnPlugins(db, invoiceId, orgCtx);
}
