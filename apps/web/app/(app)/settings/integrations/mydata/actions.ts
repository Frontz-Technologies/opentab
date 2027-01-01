"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

/** The key is in the input and in no result, error or log. */
export async function saveMyDataCredentials(formData: FormData) {
  return runAction("save_mydata_credentials", formDataToObject(formData));
}

export async function testMyDataConnection() {
  return runAction("test_mydata_connection", {});
}

export async function deleteMyDataCredentials() {
  return runAction("delete_mydata_credentials", {});
}

export async function getMyDataCredentialsStatus() {
  return runAction("get_mydata_credentials_status", {});
}
