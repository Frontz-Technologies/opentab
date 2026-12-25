"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { lookupVat as lookupVatAction } from "../contacts/actions";

export async function lookupVat(vatNumber: string) {
  return lookupVatAction(vatNumber);
}

export async function findContactByVat(vatNumber: string) {
  const cleaned = vatNumber.trim().replace(/\s/g, "").toUpperCase();
  if (!cleaned) return null;

  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  // Narrow projection for the form consumer; defaultCurrency drives the
  // currency-sync side-effect on auto-promote.
  const rows = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      company: contacts.company,
      vatNumber: contacts.vatNumber,
      type: contacts.type,
      defaultCurrency: contacts.defaultCurrency,
    })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, session.org.id), eq(contacts.vatNumber, cleaned)),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id))
    .limit(1);

  return rows[0] ?? null;
}

/** The oldest contact whose tax ID reads the same as the stated one. */
async function oldestSupplierWithTaxId(
  orgId: string,
  orgCountry: string | null,
  stated: string,
) {
  const [existing] = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      company: contacts.company,
      vatNumber: contacts.vatNumber,
      type: contacts.type,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        eq(
          taxIdSql(contacts.vatNumber, orgCountry),
          normalizeTaxId(stated, orgCountry),
        ),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id))
    .limit(1);
  return existing ?? null;
}

/** The bounded input of a quick create with its tax ID read once, or the reason it is refused. */
function readSupplierInput(raw: unknown, orgCountry: string | null) {
  const parsed = quickCreateSupplierSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.supplierName.trim()) {
    if (parsed.success) return { error: "Name is required" };
    const tooLong = parsed.error.issues.some((i) => i.code === "too_big");
    return { error: tooLong ? INPUT_TOO_LONG : "invalid_input" };
  }
  const input = parsed.data;
  const stated = input.supplierVat.trim();
  const canon = stated ? canonicalTaxId(stated, null, orgCountry) : null;
  // Text that is no tax ID is refused, never saved without it.
  if (stated && !canon) return { error: UNREADABLE_TAX_ID };
  const cleanedVat = stated ? (readableTaxText(stated) ?? "") : "";
  return { input, stated, canon, cleanedVat };
}

export async function createSupplierContact(raw: unknown) {
  const session = await getWriterSession();
  if (!session) return { success: false as const, error: FORBIDDEN };

  const read = readSupplierInput(raw, session.org.countryCode);
  if ("error" in read) return { success: false as const, error: read.error };
  const { input, stated, canon, cleanedVat } = read;
  const orgCountry = session.org.countryCode;

  // Pre-insert dedupe closes the race where two users submit the same VAT;
  // (orgId, vatNumber) is not unique, so a 23505 catch cannot help.
  if (cleanedVat) {
    const existing = await oldestSupplierWithTaxId(
      session.org.id,
      orgCountry,
      stated,
    );
    if (existing) return { success: true as const, contact: existing };
  }

  const trimmedName = input.supplierName.trim();
  const [contact] = await db
    .insert(contacts)
    .values({
      orgId: session.org.id,
      type: "supplier",
      classification: "business",
      displayName: trimmedName,
      company: trimmedName,
      vatNumber: cleanedVat || null,
      countryCode: canon?.country || orgCountry || null,
      addressLine1: input.address?.trim() || null,
      city: input.city?.trim() || null,
      postalCode: input.postalCode?.trim() || null,
      taxOffice: input.taxOffice?.trim() || null,
    })
    .returning();

  revalidatePath("/contacts");

  return {
    success: true as const,
    contact: {
      id: contact.id,
      displayName: contact.displayName,
      company: contact.company,
      vatNumber: contact.vatNumber,
      type: contact.type,
    },
  };
}
import { getSession } from "@/lib/session";
import { authorize, FORBIDDEN, authorizeSession } from "@/lib/permissions";
import {
  contacts,
  expenseAttachments,
  expenseCategories,
} from "@opentab/db/schema";
import {
  activities,
  ACTIVITY_TYPE,
  ENTITY_TYPE,
  expenses,
  createExpenseFormSchema,
  expenseAttachmentInputSchema,
  type ExpenseAttachmentInput,
} from "@/lib/entities";
import { eq, and, asc } from "drizzle-orm";
import { canonicalTaxId, readableTaxText } from "@/lib/contacts";
import { normalizeTaxId, taxIdSql } from "@/lib/documents";
import { quickCreateSupplierSchema } from "@/lib/entities";
import { db } from "@/lib/db";
import { computeFileHash } from "@/lib/expenses/duplicate-detection";
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { prepareDraftExpense } from "@/lib/expenses/draft-expenses";
import {
  generateTempId,
  storeTempFile,
  deleteTempFile,
  deleteStoredFile,
  getFile,
  moveTempToExpense,
} from "@/lib/expenses/file-storage";
import {
  addFileToExpense,
  attachStoredFile,
  checkReceiptFile,
  MAX_RECEIPT_BYTES,
} from "@/lib/expenses";

import {
  extractReceiptData,
  type ExtractedExpenseData,
} from "@/lib/expenses/ai-extraction";
import { findAiLimitError, type AiLimitCode } from "@/lib/ai-usage";
import {
  isReceiptExtractionEnabled,
  getAiSettingsSecret,
} from "@/lib/ai/settings";
import {
  applyChecked,
  markSourceRecordsDeleted,
  OrgLockTimeoutError,
  releaseSourceRecords,
} from "@/lib/documents";
import { matchView, type MatchView } from "./match-view";
import { typedDoc } from "./typed-expense";
import { lockExpense } from "@/lib/expenses";
import { enqueueInTx } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { runUpdateExpense } from "./update-expense";
import { runCheckReceiptMatch, type ReceiptForm } from "./check-receipt-match";
import { isOrgTempKey, StorageLimitError } from "@/lib/storage";

const log = createLogger("expenses");

/** The error code of a quick create whose tax ID cannot be read; the dialog translates it. */
const UNREADABLE_TAX_ID = "unreadable_tax_id";
const INPUT_TOO_LONG = "input_too_long";

/**
 * The session of a user who may change expenses, or null when the role may not
 * write. Throws when nobody is signed in.
 */
async function getWriterSession() {
  return authorizeSession("books.write");
}

/**
 * Validates client-supplied attachment input: it must name a temp file of the
 * caller's org, and type, size and hash come from the stored bytes.
 */
async function readAttachmentInput(
  orgId: string,
  attachmentJson: string | null,
): Promise<
  | { ok: true; attachment: ExpenseAttachmentInput | null }
  | { ok: false; error: { attachment: string[] } }
> {
  if (!attachmentJson) return { ok: true, attachment: null };
  const invalid = {
    ok: false as const,
    error: { attachment: ["attachmentInvalid"] },
  };
  let rawAttachment: unknown;
  try {
    rawAttachment = JSON.parse(attachmentJson);
  } catch {
    rawAttachment = null;
  }
  const parsed = expenseAttachmentInputSchema.safeParse(rawAttachment);
  if (!parsed.success || !isOrgTempKey(orgId, parsed.data.filePath)) {
    return invalid;
  }
  const stored = await getFile(parsed.data.filePath).catch(() => null);
  const check = stored && checkReceiptFile(stored);
  if (!stored || !check) return invalid;
  if (!check.ok) {
    await deleteTempFile(parsed.data.filePath).catch(() => {});
    return { ok: false, error: { attachment: [check.code] } };
  }
  return {
    ok: true,
    attachment: {
      ...parsed.data,
      mimeType: check.mime,
      fileSize: stored.length,
      fileHash: computeFileHash(stored),
    },
  };
}

/** The expense this org saved under the key of a form attempt, if any. */
async function findSavedExpense(orgId: string, key: string) {
  const [saved] = await db
    .select()
    .from(expenses)
    .where(
      and(eq(expenses.orgId, orgId), eq(expenses.importIdempotencyKey, key)),
    );
  return saved ?? null;
}

type WriterSession = NonNullable<Awaited<ReturnType<typeof getWriterSession>>>;

/**
 * Checks the typed expense against what the org has and saves it once. `stop`
 * is the answer to send back instead: a panel to show, or "busy".
 */
async function saveChecked(
  session: WriterSession,
  data: z.output<typeof createExpenseFormSchema>,
  key: string,
): Promise<
  | {
      stop: { success: false; error: { _: string[] }; match?: MatchView };
      expense?: undefined;
    }
  | {
      stop?: undefined;
      expense: NonNullable<Awaited<ReturnType<typeof findSavedExpense>>>;
      replayed: boolean;
    }
> {
  const orgId = session.org.id;
  const prepared = await prepareDraftExpense(db, orgId, data);
  let outcome: Awaited<ReturnType<typeof applyChecked>>;
  try {
    outcome = await applyChecked(
      db,
      orgId,
      typedDoc(orgId, prepared, session.org.countryCode),
      { idempotencyKey: key, separate: data.separate },
    );
  } catch (err) {
    if (!(err instanceof OrgLockTimeoutError)) throw err;
    return { stop: { success: false, error: { _: ["busy"] } } };
  }
  if (outcome.kind === "existing") {
    const match = await matchView(orgId, session.user.id, outcome.decision);
    return {
      stop: { success: false, error: { _: ["alreadyRecorded"] }, match },
    };
  }
  const expense = await findSavedExpense(orgId, key);
  if (!expense) throw new Error("The saved expense was not found");
  return { expense, replayed: outcome.replayed };
}

/** Removes the expense of a refused save; a record linked to it waits again. */
async function deleteRefusedExpense(orgId: string, expenseId: string) {
  await db.transaction(async (tx) => {
    await lockExpense(tx, orgId, expenseId);
    await releaseSourceRecords(tx, orgId, expenseId);
    await tx
      .delete(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  });
}

/** The new expense form fields, parsed (client input). */
function parseExpenseForm(formData: FormData) {
  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { error: { items: ["Invalid line items data"] } };
  }

  const parsed = createExpenseFormSchema.safeParse({
    attemptId: formData.get("attemptId") ?? "",
    separate: formData.get("separate") === "1",
    contactId: formData.get("contactId") ?? "",
    categoryId: formData.get("categoryId") ?? "",
    expenseDate: formData.get("expenseDate"),
    paymentDate: formData.get("paymentDate") ?? "",
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    supplierInvoiceNumber: formData.get("supplierInvoiceNumber") ?? "",
    contactName: formData.get("contactName") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    description: formData.get("description") ?? "",
    notes: formData.get("notes") ?? "",
    items: rawItems,
  });

  return parsed.success
    ? { data: parsed.data }
    : { error: parsed.error.flatten().fieldErrors };
}

export async function createExpense(formData: FormData) {
  const session = await getWriterSession();
  if (!session) return { success: false, error: { _: ["forbidden"] } };

  await ensureCategoriesSeeded(session.org.id, session.org.countryCode);

  const form = parseExpenseForm(formData);
  if (!form.data) return { success: false, error: form.error };
  // A repeat of a saved attempt (a double click, a lost response) is answered
  // before the file is read: the file was moved by the first call.
  const key = `form:${form.data.attemptId}`;
  const saved = await findSavedExpense(session.org.id, key);
  if (saved)
    return { success: true as const, expense: saved, replayed: true as const };

  const checked = await readAttachmentInput(
    session.org.id,
    formData.get("attachment") as string | null,
  );
  if (!checked.ok) return { success: false, error: checked.error };
  const attachment = checked.attachment;

  const outcome = await saveChecked(session, form.data, key);
  if (outcome.stop) return outcome.stop;
  const { expense } = outcome;
  if (outcome.replayed) {
    return { success: true as const, expense, replayed: true as const };
  }

  let fileNotAttached = false;
  if (attachment) {
    const attached = await attachNewFile(
      session.org.id,
      expense.id,
      attachment,
    );
    if (attached.kind === "refused") {
      await deleteRefusedExpense(session.org.id, expense.id);
      return {
        success: false,
        error: { attachment: ["usedElsewhere"] },
        ...(attached.expenseId && { expenseId: attached.expenseId }),
      };
    }
    fileNotAttached = attached.kind === "failed";
  }

  revalidatePath("/expenses");
  // On a storage error the expense stays and is returned, so a retry cannot
  // make a second one. The form tells the user the file is not attached.
  if (fileNotAttached) return { success: true, expense, fileNotAttached: true };
  return { success: true, expense };
}

/**
 * Moves the uploaded file to the new expense and claims it. refused: the file
 * is used elsewhere and the stored copy is removed. failed: storage error; the
 * caller keeps the expense.
 */
async function attachNewFile(
  orgId: string,
  expenseId: string,
  attachment: ExpenseAttachmentInput,
): Promise<
  | { kind: "attached" }
  | { kind: "failed" }
  | { kind: "refused"; expenseId?: string }
> {
  try {
    const finalPath = await moveTempToExpense(
      attachment.filePath,
      orgId,
      expenseId,
    );
    const attached = await attachStoredFile(orgId, expenseId, {
      filePath: finalPath,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      fileSize: attachment.fileSize,
      fileHash: attachment.fileHash,
    });
    if (attached.kind === "added") return { kind: "attached" };
    await deleteStoredFile(finalPath).catch(() => {});
    if (attached.kind === "already") return { kind: "attached" };
    return { kind: "refused", expenseId: attached.expenseId };
  } catch (err) {
    log.error("could not attach the file to a new expense", {
      orgId,
      expenseId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { kind: "failed" };
  }
}

/**
 * Attaches the form-uploaded file to an existing expense. The temp copy stays
 * (the sweep removes it), so the form can still save it with a new expense
 * after a refusal. A repeat after a lost answer returns already.
 */
export async function addReceiptToExpense(
  expenseId: string,
  attachmentJson: string,
): Promise<
  | { success: true; already?: true }
  | { success: false; error: Record<string, string[]> }
> {
  const session = await getWriterSession();
  if (!session) return { success: false, error: { _: ["forbidden"] } };
  const orgId = session.org.id;
  const notFound = {
    success: false as const,
    error: { attachment: ["notFound"] },
  };
  if (!z.string().uuid().safeParse(expenseId).success) return notFound;
  const checked = await readAttachmentInput(orgId, attachmentJson);
  if (!checked.ok) return { success: false, error: checked.error };
  const attachment = checked.attachment;
  if (!attachment) return notFound;

  const bytes = await getFile(attachment.filePath).catch(() => null);
  if (!bytes) {
    return { success: false, error: { attachment: ["attachmentInvalid"] } };
  }
  const added = await addFileToExpense(orgId, expenseId, {
    bytes,
    name: attachment.fileName,
  });
  if (added.kind === "refused" && added.code === "alreadyAttached") {
    return { success: true, already: true };
  }
  if (added.kind === "refused") {
    return { success: false, error: { attachment: [added.code] } };
  }
  revalidatePath(`/expenses/${expenseId}`);
  revalidatePath("/expenses");
  return { success: true };
}

export interface UploadedFileInfo {
  tempId: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
}

export type ReceiptExtractedData = {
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
};

type ReceiptSupplierMatch = {
  contactId: string;
  displayName: string;
};

export type UploadReceiptResult =
  | {
      success: true;
      fileInfo: UploadedFileInfo;
      extractedData: ReceiptExtractedData | null;
      supplierMatch: ReceiptSupplierMatch | null;
      /** The read was skipped by the AI limit or config; the file is still stored. */
      aiError?: AiLimitCode;
    }
  | {
      // duplicateExpenseId feeds the 'Open existing expense' toast; the JOIN
      // through expense.orgId keeps it same-org.
      success: false;
      error: "duplicate";
      duplicateExpenseId: string;
    }
  | { success: false; error: string };

/**
 * Reads an uploaded receipt and runs the same checks as for a file added to a
 * saved expense. Too large a file is refused before its bytes are read.
 */
async function readReceiptUpload(file: File): Promise<
  | {
      ok: true;
      buffer: Buffer;
      check: Extract<ReturnType<typeof checkReceiptFile>, { ok: true }>;
    }
  | { ok: false; error: string }
> {
  if (file.size > MAX_RECEIPT_BYTES) return { ok: false, error: "tooLarge" };
  const buffer = Buffer.from(await file.arrayBuffer());
  const check = checkReceiptFile(buffer);
  if (!check.ok) return { ok: false, error: check.code };
  return { ok: true, buffer, check };
}

type ExtractAttempt = {
  raw: Awaited<ReturnType<typeof extractReceiptData>>;
  aiError?: AiLimitCode;
};

/** The file is already stored: a budget or config error keeps it so the user can attach it by hand. */
async function extractKeepingFile(
  orgId: string,
  aiSecrets: NonNullable<Awaited<ReturnType<typeof getAiSettingsSecret>>>,
  buffer: Buffer,
  mimeType: string,
  categories: { code: string; name: string }[],
): Promise<ExtractAttempt> {
  try {
    const raw = await extractReceiptData(
      buffer,
      mimeType,
      aiSecrets.apiKey,
      aiSecrets.model,
      categories.map((c) => ({ code: c.code, name: c.name })),
      aiSecrets.baseUrl,
      undefined,
      { orgId, feature: "extraction", keySource: aiSecrets.keySource },
    );
    return { raw };
  } catch (err) {
    const limit = findAiLimitError(err);
    if (limit) {
      if (limit.code === "ai_config") {
        log.error("ai extraction not configured", { orgId });
      }
      return { raw: null, aiError: limit.code };
    }
    throw err;
  }
}

function toExtractedData(
  raw: NonNullable<ExtractAttempt["raw"]>,
  categories: { id: string; code: string }[],
): ReceiptExtractedData {
  const categoryId = raw.categoryCode
    ? (categories.find((c) => c.code === raw.categoryCode)?.id ?? null)
    : null;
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
    categoryId,
    lineItems: raw.lineItems,
  };
}

/** The stored temp path, or null when a demo organisation has no room left. */
async function storeReceiptTemp(
  orgId: string,
  tempId: string,
  buffer: Buffer,
  ext: string,
): Promise<string | null> {
  try {
    return await storeTempFile(orgId, tempId, buffer, `receipt.${ext}`);
  } catch (err) {
    if (err instanceof StorageLimitError) return null;
    throw err;
  }
}

export async function uploadAndExtractReceipt(
  formData: FormData,
): Promise<UploadReceiptResult> {
  const session = await getWriterSession();
  if (!session) return { success: false, error: "forbidden" };

  const file = formData.get("file") as File | null;
  if (!file) return { success: false, error: "No file provided" };

  const totalTimer = log.time("upload-and-extract");
  log.info("receipt upload started", {
    orgId: session.org.id,
    fileName: file.name,
    claimedType: file.type,
    fileSize: file.size,
  });

  const read = await readReceiptUpload(file);
  if (!read.ok) return { success: false, error: read.error };
  const { buffer, check } = read;
  // The type comes from the bytes, never from the browser or the file name.
  const mimeType = check.mime;
  const hash = computeFileHash(buffer);

  // Scope by orgId so another org's hash collision neither leaks nor blocks;
  // expenseAttachments has no orgId, so JOIN through expenses.
  const [duplicate] = await db
    .select({
      id: expenseAttachments.id,
      expenseId: expenseAttachments.expenseId,
    })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(
      and(
        eq(expenseAttachments.fileHash, hash),
        eq(expenses.orgId, session.org.id),
      ),
    )
    .limit(1);

  if (duplicate) {
    log.info("duplicate receipt detected", {
      orgId: session.org.id,
      fileHash: hash,
      duplicateExpenseId: duplicate.expenseId,
    });
    return {
      success: false as const,
      error: "duplicate" as const,
      duplicateExpenseId: duplicate.expenseId,
    };
  }

  // Store file immediately
  const storeTimer = log.time("file-store");
  const tempId = generateTempId();
  const filePath = await storeReceiptTemp(
    session.org.id,
    tempId,
    buffer,
    check.ext,
  );
  if (filePath === null) return { success: false, error: "demoStorage" };
  storeTimer("file stored", { tempId, filePath });

  const fileInfo: UploadedFileInfo = {
    tempId,
    filePath,
    fileName: file.name,
    mimeType,
    fileSize: buffer.length,
    fileHash: hash,
  };

  // Try AI extraction if enabled
  let extractedData: ReceiptExtractedData | null = null;
  let supplierMatch: ReceiptSupplierMatch | null = null;
  let aiError: AiLimitCode | undefined;

  const extractionEnabled = await isReceiptExtractionEnabled(session.org.id);
  if (extractionEnabled) {
    const aiSecrets = await getAiSettingsSecret(session.org.id, "extraction");
    if (aiSecrets?.apiKey) {
      log.info("ai extraction starting", {
        orgId: session.org.id,
        model: aiSecrets.model,
        mimeType,
      });

      // Fetch the org's active categories so the model can pick a real code.
      const activeCategories = await db
        .select({
          id: expenseCategories.id,
          code: expenseCategories.code,
          name: expenseCategories.name,
        })
        .from(expenseCategories)
        .where(
          and(
            eq(expenseCategories.orgId, session.org.id),
            eq(expenseCategories.active, true),
          ),
        );

      const extractTimer = log.time("ai-extraction");
      const attempt = await extractKeepingFile(
        session.org.id,
        aiSecrets,
        buffer,
        mimeType,
        activeCategories,
      );
      const raw = attempt.raw;
      aiError = attempt.aiError;
      extractTimer(
        raw ? "ai extraction succeeded" : "ai extraction returned no data",
        {
          model: aiSecrets.model,
          hasResult: !!raw,
          hasVendor: !!raw?.vendorName,
          hasTotal: !!raw?.totalAmount,
        },
      );

      extractedData = raw ? toExtractedData(raw, activeCategories) : null;

      // Try supplier matching if we got a VAT number or name
      if (raw?.vendorVat || raw?.vendorName) {
        supplierMatch = await matchSupplier(
          db,
          session.org.id,
          raw.vendorVat || null,
          raw.vendorName,
        );
      }

      if (supplierMatch) {
        log.info("supplier matched", {
          orgId: session.org.id,
          contactId: supplierMatch.contactId,
          displayName: supplierMatch.displayName,
        });
      }
    } else {
      log.warn("ai extraction enabled but no API key configured", {
        orgId: session.org.id,
      });
    }
  } else {
    log.debug("ai extraction disabled", { orgId: session.org.id });
  }

  totalTimer("upload and extract complete", {
    hasExtraction: !!extractedData,
    hasSupplierMatch: !!supplierMatch,
  });

  return {
    success: true,
    fileInfo,
    extractedData,
    supplierMatch,
    ...(aiError ? { aiError } : {}),
  };
}

/**
 * After a receipt is read and before the form is filled: the panel for a
 * document the user has already, or `null`. Read only; the save checks again.
 */
export async function checkReceiptMatch(fields: ReceiptForm) {
  const session = await getWriterSession();
  if (!session) return { success: false as const, error: "forbidden" as const };
  return runCheckReceiptMatch(session, fields);
}

export async function cleanupTempAttachment(filePath: string) {
  const session = await getWriterSession();
  if (!session) return { success: false, error: FORBIDDEN };

  // Only the caller's own temp files
  if (!isOrgTempKey(session.org.id, filePath)) return { success: false };

  await deleteTempFile(filePath);
  return { success: true };
}

export async function updateExpense(id: string, formData: FormData) {
  const session = await getWriterSession();
  if (!session) return { success: false, error: { _: ["forbidden"] } };

  const result = await runUpdateExpense(session.org, id, formData);
  if (result.success) {
    revalidatePath("/expenses");
    revalidatePath(`/expenses/${id}`);
    revalidatePath("/inbox");
    revalidatePath("/reports");
    revalidatePath("/dashboard");
  }
  return result;
}

export async function deleteExpense(id: string) {
  const session = await getWriterSession();
  if (!session) return { success: false, error: "forbidden" };

  // The file cleanup is saved with the delete in one transaction; the worker's
  // outbox drain queues it, even if Redis is down. Attachments are read after
  // the expense lock so a concurrent attach is not missed.
  const attachmentsQueued = await db.transaction(async (tx) => {
    const locked = await lockExpense(tx, session.org.id, id);
    if (!locked) return null;

    await markSourceRecordsDeleted(tx, session.org.id, { expenseId: id });
    // The replaced-lines rows hold the old lines and have no foreign key to the
    // expense: they go with it.
    await tx
      .delete(activities)
      .where(
        and(
          eq(activities.orgId, session.org.id),
          eq(activities.entityType, ENTITY_TYPE.EXPENSE),
          eq(activities.entityId, id),
          eq(activities.type, ACTIVITY_TYPE.EXPENSE_LINES_REPLACED),
        ),
      );

    const attachments = await tx
      .select({ filePath: expenseAttachments.filePath })
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, id));

    if (attachments.length > 0) {
      await enqueueInTx(tx, session.org.id, "delete-expense-files", {
        orgId: session.org.id,
        expenseId: id,
        filePaths: attachments.map((a) => a.filePath),
      });
    }

    await tx
      .delete(expenses)
      .where(and(eq(expenses.id, id), eq(expenses.orgId, session.org.id)));

    return attachments.length;
  });

  if (attachmentsQueued === null) {
    return { success: false, error: "Expense not found" };
  }

  log.info("expense deleted", {
    orgId: session.org.id,
    expenseId: id,
    attachmentsQueued,
  });

  revalidatePath("/expenses");
  return { success: true };
}
