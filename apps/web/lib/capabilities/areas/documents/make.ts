import { createBill, createSale, type Kind } from "@/lib/books";
import { giveCreditItsFile, raiseTypedSuggestion } from "@/lib/documents";
import { ACTIVITY_TYPE } from "@/lib/entities";
import type { ExecutionContext } from "../../core/context";
import { recordDocumentActivity } from "./activity";

/** Writes one new document and, when it is new, its history; a bill also gets its "Possibly the same as" card. */
export async function makeDocument(
  ctx: ExecutionContext,
  input: {
    kind: Kind;
    document: Parameters<typeof createBill>[1]["document"];
    /** The form's attempt: a second save of the same open form gives the first document. */
    attemptId?: string;
    credits?: { documentId: string; amount?: string }[];
    paidOn?: string | null;
    fileId?: string;
    issue: boolean;
  },
) {
  const { kind, document, credits, issue } = input;
  const { orgId } = ctx.principal;
  const key = input.attemptId ? `form:${input.attemptId}` : undefined;
  const made =
    kind === "bill"
      ? await createBill(ctx.db, {
          document,
          paidOn: input.paidOn ?? undefined,
          fileId: input.fileId,
          importIdempotencyKey: key,
        })
      : await createSale(ctx.db, {
          document: { ...document, importIdempotencyKey: key },
          credits: credits?.map((c) => ({
            toDocumentId: c.documentId,
            amount: c.amount,
          })),
          issue,
          now: ctx.now(),
        });
  if (!made.created) return made;
  if (input.fileId && kind === "supplier_credit") {
    await giveCreditItsFile(ctx.db, orgId, made.id, input.fileId);
  }
  await recordDocumentActivity(ctx, {
    kind,
    id: made.id,
    type: issue
      ? ACTIVITY_TYPE.DOCUMENT_ISSUED
      : ACTIVITY_TYPE.DOCUMENT_CREATED,
    payload: {
      ...(issue && { created: true }),
      ...(credits && { credits: credits.length }),
    },
  });
  if (kind === "bill") await raiseTypedSuggestion(ctx.db, orgId, made.id);
  return made;
}
