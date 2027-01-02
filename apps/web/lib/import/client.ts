/** What the browser takes from the import: no database and no server module. */
export { mappedCells } from "./core/cell-text";
export {
  buildErrorCsv,
  wordImportMessage,
  type ImportTranslator,
} from "./core/error-csv";
export type { ImportMessage } from "./core/types";
export {
  buildSamplesByHeader,
  MAX_HEADERS,
  MAX_HEADER_CHARS,
} from "./core/samples";
export { formatCard, type CardShape } from "./preview-formatter";

/** Loaded on the first file, so the wizard's page does not carry them. */
export async function loadMapping() {
  const { autoMap } = await import("./core/mapper");
  const { getImporter } = await import("./importers");
  return { autoMap, getImporter };
}
