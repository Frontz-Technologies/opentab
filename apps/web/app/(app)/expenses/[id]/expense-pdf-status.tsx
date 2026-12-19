import { can, type Role } from "@/lib/permissions";
import { getPdfStateForExpense } from "@/lib/document-fetch";
import { PdfFetchStatus } from "./pdf-fetch-status";

/** Shows what happened to the provider PDF of an expense, when one was looked for. */
export async function ExpensePdfStatus({
  orgId,
  expenseId,
  role,
}: {
  orgId: string;
  expenseId: string;
  role: Role;
}) {
  const pdfState = await getPdfStateForExpense(orgId, expenseId);
  if (!pdfState) return null;
  return (
    <PdfFetchStatus
      documentId={pdfState.documentId}
      state={pdfState.state}
      canRetry={can(role, "settings.manage")}
    />
  );
}
