"use server";

import { runAction } from "@/lib/web-context";
import type { PeriodKey } from "@/lib/reports";

export async function getDashboardData(period: PeriodKey) {
  return runAction("get_dashboard_data", { period });
}

export async function hasAnyData() {
  return runAction("has_any_data", {});
}
