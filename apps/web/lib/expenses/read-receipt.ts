import { and, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import { findAiLimitError, type AiLimitCode } from "@/lib/ai-usage";
import {
  getAiSettingsSecret,
  isReceiptExtractionEnabled,
} from "@/lib/ai/settings";
import { createLogger } from "@/lib/logging";
import type { Db } from "@opentab/db";
import type { FileScope } from "./document-files";
import { extractReceiptData, type ExtractedExpenseData } from "./ai-extraction";
import { matchSupplier } from "./supplier-matching";

const log = createLogger("read-receipt");

/** What the expense form takes from a read receipt; a field the file did not show is null. */
export interface ReceiptRead {
  extractedData: {
    vendorName: string | null;
    vendorVat: string | null;
    /** The invoice or receipt number as printed. */
    documentNumber: string | null;
    date: string | null;
    totalAmount: string | null;
    /** Net and VAT as printed, for the price basis; null when not printed. */
    netAmount: string | null;
    vatAmount: string | null;
    currency: string | null;
    description: string | null;
    categoryId: string | null;
    lineItems: ExtractedExpenseData["lineItems"];
  } | null;
  supplierMatch: { contactId: string; displayName: string } | null;
  /** The file is a supplier credit: it never fills the bill form. */
  creditNote?: true;
  /** The read was skipped by the AI limit or config; the file is still stored. */
  aiError?: AiLimitCode;
}

const NOTHING: ReceiptRead = { extractedData: null, supplierMatch: null };

const activeCategoriesOf = (db: Db, orgId: string) =>
  db
    .select({
      id: expenseCategories.id,
      code: expenseCategories.code,
      name: expenseCategories.name,
    })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        eq(expenseCategories.active, true),
      ),
    );

function toRead(
  raw: NonNullable<Awaited<ReturnType<typeof extractReceiptData>>>,
  categories: { id: string; code: string }[],
): NonNullable<ReceiptRead["extractedData"]> {
  return {
    vendorName: raw.vendorName,
    vendorVat: raw.vendorVat,
    documentNumber: raw.documentNumber,
    date: raw.date,
    totalAmount: raw.totalAmount,
    netAmount: raw.netAmount,
    vatAmount: raw.vatAmount,
    currency: raw.currency,
    description: raw.description,
    categoryId: categories.find((c) => c.code === raw.categoryCode)?.id ?? null,
    lineItems: raw.lineItems,
  };
}

/**
 * Reads a stored receipt, when the organisation has reading switched on. A
 * limit or a missing setting is told to the form, not thrown: the file is kept
 * and the person types the rest.
 */
export async function readReceipt(
  scope: FileScope,
  orgId: string,
  file: { bytes: Buffer; mimeType: string },
): Promise<ReceiptRead> {
  if (!(await isReceiptExtractionEnabled(orgId))) return NOTHING;
  const ai = await getAiSettingsSecret(orgId, "extraction");
  if (!ai?.apiKey) {
    log.warn("ai extraction enabled but no API key configured", { orgId });
    return NOTHING;
  }
  const categories = await scope((db) => activeCategoriesOf(db, orgId));
  const timer = log.time("ai-extraction");
  let raw: Awaited<ReturnType<typeof extractReceiptData>>;
  try {
    raw = await extractReceiptData(
      file.bytes,
      file.mimeType,
      ai.apiKey,
      ai.model,
      categories.map((c) => ({ code: c.code, name: c.name })),
      ai.baseUrl,
      undefined,
      { orgId, feature: "extraction", keySource: ai.keySource },
    );
  } catch (err) {
    const limit = findAiLimitError(err);
    if (!limit) throw err;
    if (limit.code === "ai_config") {
      log.error("ai extraction not configured", { orgId });
    }
    return { ...NOTHING, aiError: limit.code };
  }
  timer("ai extraction done", { model: ai.model, hasResult: !!raw });
  if (!raw) return NOTHING;
  const supplierMatch =
    raw.vendorVat || raw.vendorName
      ? await scope((db) =>
          matchSupplier(db, orgId, raw.vendorVat || null, raw.vendorName),
        )
      : null;
  return {
    extractedData: toRead(raw, categories),
    supplierMatch,
    ...(raw.documentType === "credit_note" && { creditNote: true }),
  };
}
