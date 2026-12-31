// The validator answers with message keys; these words them as the wizard does.
import en from "@/messages/en.json";
import { wordImportMessage } from "@/lib/import/core/error-csv";
import { validateRows } from "@/lib/import/core/validator";

export function validateWorded(
  args: Parameters<typeof validateRows>,
  messages: Record<string, unknown> = en.import,
) {
  const t = (key: string, values: Record<string, unknown> = {}) =>
    String(messages[key]).replace(/\{(\w+)\}/g, (_m, name) =>
      String(values[name]),
    );
  return validateRows(...args).map((r) =>
    r.kind === "ok"
      ? r
      : { ...r, messages: r.messages.map((m) => wordImportMessage(t, m)) },
  );
}
