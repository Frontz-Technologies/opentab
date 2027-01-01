import { can, type MemberRole } from "@/lib/permissions";
import { getPdfStateForExpense } from "@/lib/document-fetch";
import { PdfFetchStatus } from "./pdf-fetch-status";

/** Shows what happened to the provider PDF of an expense, when one was looked for. */
export async function ExpensePdfStatus({
  orgId,
  documentId,
  role,
}: {
  orgId: string;
  documentId: string;
  role: MemberRole;
}) {
  const pdfState = await getPdfStateForExpense(orgId, documentId);
  if (!pdfState) return null;
  return (
    <PdfFetchStatus
      documentId={pdfState.documentId}
      state={pdfState.state}
      canRetry={can(role, "settings.manage")}
    />
  );
}
