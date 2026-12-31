"use client";

import { useEffect, useReducer, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  cleanupImport,
  getAiSuggestions,
  uploadImportCsv,
} from "./temp-file-actions";
import { runImportBatches, type ImportTotals } from "./run-import";
import {
  buildSamplesByHeader,
  MAX_HEADERS,
  MAX_HEADER_CHARS,
} from "@/lib/import/core/samples";
import { isForbidden } from "@/components/forms/is-forbidden";
import { forbiddenMessage } from "@/components/forms/capability-error";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  buildErrorCsv,
  type ImportTranslator,
} from "@/lib/import/core/error-csv";
import { WizardStepper } from "@/components/import/wizard-stepper";
import { UploadDropzone } from "@/components/import/upload-dropzone";
import { type AiSuggestion } from "@/components/import/mapping-panel";
import { DoneSummary } from "@/components/import/done-summary";
import { ReviewStep, type ParsedImport } from "./review-step";

interface WizardProps {
  entityKey: string;
  salesImport: boolean;
  fields: Array<{ name: string; required: boolean }>;
}

// The `nav` message that names each importable entity in the user's language.
const ENTITY_NAV_KEY: Record<
  string,
  "contacts" | "expenses" | "invoices" | "creditNotes"
> = {
  contacts: "contacts",
  expenses: "expenses",
  invoices: "invoices",
  "credit-notes": "creditNotes",
};

type Step = "upload" | "review" | "done";

interface State {
  step: Step;
  parsing: boolean;
  parsed: ParsedImport | null;
  mapping: Record<string, string | null>;
  skipped: Set<number>;
  autoCreateContact: boolean;
  pricesIncludeTax: boolean;
  aiLoading: boolean;
  aiSuggestions: AiSuggestion[];
  // Documents saved by the batches so far.
  savedCount: number;
  result: {
    created: number;
    skippedDup: number;
    skippedByUser: number;
    failed: number;
    errorCsv: string | null;
    stoppedAtRow?: number | null;
    existingDraftRows?: number[];
  } | null;
}

type Action =
  | { type: "PARSING" }
  | { type: "PARSED"; parsed: State["parsed"]; mapping: State["mapping"] }
  | { type: "PARSE_ERROR" }
  | { type: "MAP"; mapping: State["mapping"] }
  | { type: "TOGGLE_SKIP"; rowNumber: number }
  | { type: "TOGGLE_AUTO_CREATE_CONTACT"; value: boolean }
  | { type: "TOGGLE_PRICES_INCLUDE_TAX"; value: boolean }
  | { type: "AI_LOADING"; loading: boolean }
  | { type: "AI_SUGGESTIONS"; suggestions: AiSuggestion[] }
  | { type: "PROGRESS"; savedCount: number }
  | { type: "RESULT"; result: State["result"] };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "PARSING":
      return { ...state, parsing: true };
    case "PARSED":
      return {
        ...state,
        parsing: false,
        parsed: action.parsed,
        mapping: action.mapping,
        step: "review",
      };
    case "PARSE_ERROR":
      return {
        ...state,
        parsing: false,
        parsed: null,
        mapping: {},
        skipped: new Set<number>(),
        aiSuggestions: [],
      };
    case "MAP":
      return { ...state, mapping: action.mapping };
    case "TOGGLE_SKIP": {
      const next = new Set(state.skipped);
      if (next.has(action.rowNumber)) next.delete(action.rowNumber);
      else next.add(action.rowNumber);
      return { ...state, skipped: next };
    }
    case "TOGGLE_AUTO_CREATE_CONTACT":
      return { ...state, autoCreateContact: action.value };
    case "TOGGLE_PRICES_INCLUDE_TAX":
      return { ...state, pricesIncludeTax: action.value };
    case "AI_LOADING":
      return { ...state, aiLoading: action.loading };
    case "AI_SUGGESTIONS": {
      // Auto-applied suggestions merge into the mapping, but only where the
      // user hasn't already mapped that header (manual override always wins).
      const next = { ...state.mapping };
      for (const s of action.suggestions) {
        if (s.autoApply && !next[s.theirHeader]) {
          next[s.theirHeader] = s.ourField;
        }
      }
      return { ...state, aiSuggestions: action.suggestions, mapping: next };
    }
    case "PROGRESS":
      return { ...state, savedCount: action.savedCount };
    case "RESULT":
      return { ...state, result: action.result, step: "done" };
  }
}

const AI_ERROR_KEY = {
  ai_budget_exceeded: "aiBudgetExceeded",
  ai_demo_unavailable: "aiDemoUnavailable",
  ai_config: "aiConfig",
} as const;

/** The server's reason for a refused upload, in the user's language where there is a text. */
function useUploadErrorText() {
  const noPermission = useTranslations("common")("noPermission");
  const tExpenses = useTranslations("expenses");
  return (result: { error: string }): string => {
    if (isForbidden(result)) return noPermission;
    return result.error === "demoStorage"
      ? tExpenses("fileError.demoStorage")
      : result.error;
  };
}

function download(csv: string, filename: string) {
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// The header row only, required columns first.
function sampleCsv(fields: WizardProps["fields"]): string {
  const columns = [...fields].sort(
    (a, b) => Number(b.required) - Number(a.required),
  );
  return columns.map((f) => f.name).join(",") + "\n";
}

function doneResult(
  { refused, stopped, ...counts }: ImportTotals,
  entityKey: string,
  t: ImportTranslator,
): NonNullable<State["result"]> {
  return {
    ...counts,
    failed: refused.length,
    errorCsv: refused.length ? buildErrorCsv(refused, t) : null,
    // Only document files report where they stopped.
    stoppedAtRow: stopped ? 0 : entityKey === "contacts" ? undefined : null,
  };
}

export function ImportWizard({ entityKey, salesImport, fields }: WizardProps) {
  const t = useTranslations("import");
  const entityName = useTranslations("nav")(ENTITY_NAV_KEY[entityKey]);
  const tCommon = useTranslations("common");
  const numberFormat = useNumberFormat();
  const uploadErrorText = useUploadErrorText();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [state, dispatch] = useReducer(reducer, {
    step: "upload" as Step,
    parsing: false,
    parsed: null,
    mapping: {},
    skipped: new Set<number>(),
    autoCreateContact: true,
    pricesIncludeTax: false,
    aiLoading: false,
    aiSuggestions: [],
    savedCount: 0,
    result: null,
  } satisfies State);

  useEffect(() => {
    const importId = state.parsed?.importId;
    if (!importId) return;
    // Reaching "done" ran the cleanup below once, which deleted the file.
    if (state.step === "done") return;

    const onUnload = () => {
      navigator.sendBeacon(
        "/api/import/cleanup",
        new Blob([JSON.stringify({ importId })], {
          type: "application/json",
        }),
      );
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      void cleanupImport({ importId });
    };
  }, [state.parsed?.importId, state.step]);

  async function handleFile(file: File) {
    dispatch({ type: "PARSING" });
    try {
      const formData = new FormData();
      formData.set("file", file);
      const result = await uploadImportCsv(formData);
      if (!result.ok) {
        toast.error(uploadErrorText(result));
        dispatch({ type: "PARSE_ERROR" });
        return;
      }

      const { autoMap } = await import("@/lib/import/core/mapper");
      const { getImporter } = await import("@/lib/import/importers");
      const importer = getImporter(entityKey);
      const mapping = autoMap(result.parsed.headers, importer.aliases);
      dispatch({ type: "PARSED", parsed: result.parsed, mapping });

      // Same bounds the server checks; a longer header or a wider file just
      // gets no suggestion for the extra columns instead of none at all.
      const unmapped = result.parsed.headers
        .filter((h) => !mapping[h] && h.length <= MAX_HEADER_CHARS)
        .slice(0, MAX_HEADERS);
      if (unmapped.length > 0) {
        dispatch({ type: "AI_LOADING", loading: true });
        const samplesByHeader = buildSamplesByHeader(
          result.parsed.sample,
          unmapped,
        );
        getAiSuggestions(entityKey, {
          unmappedHeaders: unmapped,
          samplesByHeader,
        })
          .then((suggestions) => {
            if ("error" in suggestions) {
              toast.error(t(AI_ERROR_KEY[suggestions.error]));
              return;
            }
            dispatch({ type: "AI_SUGGESTIONS", suggestions });
          })
          .catch(() => {
            // Suggestions are optional: no toast, the mapping works without them.
          })
          .finally(() => {
            dispatch({ type: "AI_LOADING", loading: false });
          });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
      dispatch({ type: "PARSE_ERROR" });
    }
  }

  // A ref, not state: two clicks can arrive before the next render.
  const commitInFlight = useRef(false);

  function handleCommit() {
    if (!state.parsed || commitInFlight.current) return;
    commitInFlight.current = true;
    const { importId } = state.parsed;
    startTransition(async () => {
      try {
        dispatch({ type: "PROGRESS", savedCount: 0 });
        const run = await runImportBatches(
          {
            entityKey,
            importId,
            mapping: state.mapping,
            skippedByUser: Array.from(state.skipped),
            createContacts: state.autoCreateContact,
            pricesIncludeTax: state.pricesIncludeTax,
            numberFormat,
          },
          (savedCount) => dispatch({ type: "PROGRESS", savedCount }),
        );
        if (!run.ok) {
          toast.error(
            run.error.code === "forbidden"
              ? forbiddenMessage(run.error, tCommon)
              : t("notRun"),
          );
          return;
        }
        dispatch({
          type: "RESULT",
          result: doneResult(run.totals, entityKey, t as ImportTranslator),
        });
      } finally {
        commitInFlight.current = false;
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <h1 className="font-headline text-2xl font-bold text-on-surface">
          {t("heading", { entity: entityName })}
        </h1>
        <WizardStepper
          steps={[
            { id: "upload", label: t("step.upload") },
            { id: "review", label: t("step.review") },
            { id: "done", label: t("step.done") },
          ]}
          currentId={state.step}
        />
      </div>

      {state.step === "upload" && (
        <UploadDropzone
          parsing={state.parsing}
          onFile={handleFile}
          onDownloadSample={() =>
            download(sampleCsv(fields), `${entityKey}-sample.csv`)
          }
        />
      )}

      {state.step === "review" && state.parsed && (
        <ReviewStep
          entityKey={entityKey}
          salesImport={salesImport}
          fields={fields}
          parsed={state.parsed}
          mapping={state.mapping}
          skipped={state.skipped}
          autoCreateContact={state.autoCreateContact}
          pricesIncludeTax={state.pricesIncludeTax}
          aiLoading={state.aiLoading}
          aiSuggestions={state.aiSuggestions}
          pending={isPending}
          savedCount={state.savedCount}
          onMappingChange={(m) => dispatch({ type: "MAP", mapping: m })}
          onAutoCreateContactChange={(v) =>
            dispatch({ type: "TOGGLE_AUTO_CREATE_CONTACT", value: v })
          }
          onPricesIncludeTaxChange={(v) =>
            dispatch({ type: "TOGGLE_PRICES_INCLUDE_TAX", value: v })
          }
          onToggleSkip={(rn) =>
            dispatch({ type: "TOGGLE_SKIP", rowNumber: rn })
          }
          onContinue={handleCommit}
        />
      )}

      {state.step === "done" && state.result && (
        <DoneSummary
          result={state.result}
          entityName={entityName}
          onDownloadErrors={() => {
            const csv = state.result?.errorCsv;
            if (csv) download(csv, "import-errors.csv");
          }}
          onDone={() => router.push(`/${entityKey}`)}
        />
      )}
    </div>
  );
}
