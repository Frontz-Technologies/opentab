"use server";

import { runAction } from "@/lib/capabilities";

export async function closeFiscalPeriod(input: {
  startsOn: string;
  endsOn: string;
}) {
  return runAction("close_fiscal_period", input);
}

export async function reopenFiscalPeriod(id: string) {
  return runAction("reopen_fiscal_period", { id });
}
