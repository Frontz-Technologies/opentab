"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

/** The values are in the input and in no result, error or log. */
export async function saveIntegrationCredentials(
  slug: string,
  formData: FormData,
) {
  return runAction("save_integration_credentials", {
    slug,
    values: formDataToObject(formData),
  });
}

export async function testIntegrationConnection(slug: string) {
  return runAction("test_integration_connection", { slug });
}

export async function deleteIntegrationCredentials(slug: string) {
  return runAction("delete_integration_credentials", { slug });
}
