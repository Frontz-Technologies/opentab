"use server";

// The temporary upload of the import wizard. No record is written here; the
// import itself is `importRecords` in actions.ts.
import { randomUUID } from "crypto";
import { authorize } from "@/lib/authorize";
import { FORBIDDEN } from "@/lib/permissions";
import {
  storeImportTempFile,
  deleteTempFile,
} from "@/lib/expenses/file-storage";
import {
  aiSuggestionsInputSchema,
  getImporter,
  isValidImportId,
  parseCsv,
  type AiSuggestionsInput,
} from "@/lib/import";
import {
  getAiColumnMatches,
  type AiSuggestion,
} from "@/lib/import/core/ai-match";
import { getAiSettings, getAiSettingsSecret } from "@/lib/ai";
import { findAiLimitError, type AiLimitCode } from "@/lib/ai-usage";
import { getTranslations } from "next-intl/server";
import { StorageLimitError } from "@/lib/storage";
import { inOrg } from "@/lib/tenancy";

export interface ParsedSummary {
  importId: string;
  headers: string[];
  rowCount: number;
  sample: Record<string, string>[];
}

const SAMPLE_ROW_CAP = 50;

export async function uploadImportCsv(
  formData: FormData,
): Promise<{ ok: true; parsed: ParsedSummary } | { ok: false; error: string }> {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, error: FORBIDDEN };

  const file = formData.get("file");
  if (!(file instanceof Blob)) {
    return { ok: false, error: "No file supplied" };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const originalName = file instanceof File ? file.name : "import.csv";

  let parsed;
  try {
    parsed = await parseCsv(buffer);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to parse CSV",
    };
  }

  const importId = `tmp_${randomUUID()}`;
  try {
    await storeImportTempFile(principal.orgId, importId, buffer, originalName);
  } catch (err) {
    if (err instanceof StorageLimitError) {
      return { ok: false, error: "demoStorage" };
    }
    throw err;
  }

  return {
    ok: true,
    parsed: {
      importId,
      headers: parsed.headers,
      rowCount: parsed.rows.length,
      sample: parsed.rows.slice(0, SAMPLE_ROW_CAP),
    },
  };
}

// Idempotently deletes an in-flight import's temp CSV when the user leaves.
// beforeunload uses /api/import/cleanup: Server Actions can't take beacons.
export async function cleanupImport(args: { importId: string }) {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, error: "forbidden" };
  // Only touches `${orgId}/imports/tmp/`.
  if (!isValidImportId(args.importId)) return { ok: false };
  const key = `${principal.orgId}/imports/tmp/${args.importId}.csv`;
  await deleteTempFile(key);
  return { ok: true };
}

export async function getAiSuggestions(
  entityKey: string,
  input: AiSuggestionsInput,
): Promise<AiSuggestion[] | { error: AiLimitCode }> {
  const principal = await authorize("settings.manage");
  if (!principal) return [];

  const parsed = aiSuggestionsInputSchema.safeParse({ ...input, entityKey });
  if (!parsed.success) {
    const t = await getTranslations("import");
    throw new Error(t("errorInvalidAiInput"));
  }

  const importer = getImporter(parsed.data.entityKey);

  // The organisation's AI switch overrides a deployment key, as in mail
  // reading: off means no suggestions. No settings row: the key applies.
  const settings = await inOrg(
    { orgId: principal.orgId },
    (db) => getAiSettings(principal.orgId, db),
    { readOnly: true },
  );
  if (settings && !settings.enabled) return [];

  const aiSecrets = await getAiSettingsSecret(principal.orgId, "extraction");
  if (!aiSecrets?.apiKey) return [];

  try {
    return await getAiColumnMatches({
      apiKey: aiSecrets.apiKey,
      baseUrl: aiSecrets.baseUrl,
      model: aiSecrets.model,
      usage: {
        orgId: principal.orgId,
        feature: "import_match",
        keySource: aiSecrets.keySource,
      },
      entityKey: parsed.data.entityKey,
      fields: importer.fields.map((f) => ({
        name: f.name,
        required: f.required,
        hint: f.hint,
        confirmOnly: f.confirmOnly,
      })),
      unmappedHeaders: parsed.data.unmappedHeaders,
      samplesByHeader: parsed.data.samplesByHeader,
    });
  } catch (err) {
    const limit = findAiLimitError(err);
    if (limit) return { error: limit.code };
    throw err;
  }
}
