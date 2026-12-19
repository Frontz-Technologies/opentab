import { redirect } from "next/navigation";

// Deep links to /reports/vat and /reports/tax-projection still resolve
// directly; /reports alone always lands on the default report.
export default function ReportsLandingPage() {
  redirect("/reports/pnl");
}
