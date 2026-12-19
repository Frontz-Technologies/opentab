// Blocks path-traversal segments in storage keys on the local-FS backend.
// Outside Server Actions: Next.js requires every export there to be async.
export const IMPORT_ID_REGEX =
  /^tmp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isValidImportId(id: unknown): id is string {
  return typeof id === "string" && IMPORT_ID_REGEX.test(id);
}
