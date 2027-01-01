"use server";

import { runAction } from "@/lib/capabilities";

/** The signed-in user's saved assistant threads, newest first. */
export async function listAiThreads() {
  return runAction("list_ai_threads", {});
}

/** One of the signed-in user's threads. */
export async function loadAiThread(input: unknown) {
  return runAction("get_ai_thread", input);
}

/** Deletes one of the signed-in user's threads. */
export async function deleteAiThread(input: unknown) {
  return runAction("delete_ai_thread", input);
}
