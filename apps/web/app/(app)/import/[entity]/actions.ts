"use server";

import { runAction } from "@/lib/web-context";

/** Imports the next documents of the uploaded file. */
export async function importRecords(input: unknown) {
  return runAction("import_records", input);
}

/** What the import would do with the file's contact names. */
export async function previewContacts(input: unknown) {
  return runAction("preview_import_contacts", input);
}
