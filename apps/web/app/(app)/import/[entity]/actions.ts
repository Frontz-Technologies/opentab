"use server";

import { runAction } from "@/lib/capabilities";

/** Imports the next documents of the uploaded file. */
export async function importRecords(input: unknown) {
  return runAction("import_records", input);
}
