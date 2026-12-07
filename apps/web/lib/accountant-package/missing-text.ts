import { createTranslator } from "use-intl/core";

export type PackageLocale = "en" | "el" | "es";

const LOCALES: readonly PackageLocale[] = ["en", "el", "es"];

const loaders: Record<PackageLocale, () => Promise<{ default: object }>> = {
  en: () => import("../../messages/en.json"),
  el: () => import("../../messages/el.json"),
  es: () => import("../../messages/es.json"),
};

export type MissingLine = {
  section: "issued" | "received";
  date: string;
  counterparty: string | null;
  number: string | null;
};

type Translate = (key: string, values?: Record<string, string>) => string;

/** A valid locale, or `en` for anything else. */
export function resolveLocale(raw: unknown): PackageLocale {
  return LOCALES.find((l) => l === raw) ?? "en";
}

/**
 * Translator for the `accountant.missingFile` messages. The job has no
 * request, so the messages are loaded directly.
 */
export async function loadMissingTranslator(
  raw: unknown,
): Promise<{ t: Translate; locale: PackageLocale }> {
  const locale = resolveLocale(raw);
  const messages = (await loaders[locale]()).default;
  // The messages file is typed by next-intl's global augmentation; the
  // cast keeps this helper independent of the app's message types.
  const t = createTranslator({
    locale,
    messages,
    namespace: "accountant.missingFile",
  } as never) as unknown as Translate;
  return { t, locale };
}

/**
 * The text of `MISSING.txt`: a title, an intro, a note on what is left out on
 * purpose and one line per document.
 */
export function renderMissingText(t: Translate, lines: MissingLine[]): string {
  const dash = t("none");
  const body = lines.map((line) =>
    t("line", {
      section: t(line.section),
      date: line.date,
      counterparty: line.counterparty?.trim() || dash,
      number: line.number?.trim() || dash,
    }),
  );
  return [t("title"), "", t("intro"), t("leftOut"), "", ...body, ""].join("\n");
}
