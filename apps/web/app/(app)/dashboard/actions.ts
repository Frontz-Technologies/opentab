"use server";

import { runAction } from "@/lib/capabilities";
import type { PeriodKey } from "@/lib/reports/types";

export async function getDashboardData(period: PeriodKey) {
  return runAction("get_dashboard_data", { period });
}

export async function hasAnyData() {
  return runAction("has_any_data", {});
}
