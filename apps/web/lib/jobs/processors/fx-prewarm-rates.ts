import { runPrewarmRates } from "@/lib/fx";

/** The rate cache holds no tenant data: it runs on the app connection. */
export async function processFxPrewarmRates(): Promise<void> {
  await runPrewarmRates();
}
