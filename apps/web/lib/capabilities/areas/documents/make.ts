import {
  createBill,
  createSale,
  defaultDueDate,
  PURCHASE_KINDS,
  updateDocument,
  type HeaderChanges,
  type Kind,
} from "@/lib/books";
import {
  giveCreditItsFile,
  raiseTypedSuggestion,
  takeOrgTurn,
} from "@/lib/inbox";
import { ACTIVITY_TYPE } from "@/lib/entities";
import type { ExecutionContext } from "../../core/context";
import { recordDocumentActivity } from "./activity";
import { viewOf } from "./view";

type NewContent = Parameters<typeof createBill>[1]["document"];
type Credits = { documentId: string; amount?: string }[];

/** A sale draft sent again takes the new content; a bill keeps its first. */
const takesResend = (kind: Kind) => !PURCHASE_KINDS.includes(kind);

/** Whether a create found its attemptId used and therefore writes nothing. */
export function writesNothing(kind: Kind, output?: object) {
  const made = output as { replayed?: boolean; status?: string } | undefined;
  return !!made?.replayed && !(takesResend(kind) && made.status === "draft");
}

/** A document without what every write renews, to tell whether one changed it. */
const contentShown = (view: object) =>
  JSON.stringify(view, (key, value) =>
    ["id", "lineId", "version", "updatedAt"].includes(key) ? undefined : value,
  );

const linksOf = (credits?: Credits) =>
  credits?.map((c) => ({ toDocumentId: c.documentId, amount: c.amount }));

/**
 * The resend of an open form over the draft its first send made: the draft is
 * brought to what the form holds now, with the due date of the client's terms
 * when none was sent. An issued document stays as it is.
 */
async function bringDraftTo(
  ctx: ExecutionContext,
  kind: Kind,
  id: string,
  document: NewContent,
  credits?: Credits,
) {
  const { orgId } = ctx.principal;
  const stored = await viewOf(ctx.db, orgId, id, kind);
  if (stored.status !== "draft") return;
  const {
    orgId: _org,
    kind: _kind,
    origin: _origin,
    content,
    rateBase,
    seriesId: _series,
    ...header
  } = document;
  const changes = { ...header } as HeaderChanges;
  if (kind === "invoice" || kind === "debit_note") {
    const due = await defaultDueDate(ctx.db, {
      ...document,
      issuer: "opentab",
    });
    changes.dueDate = due ?? null;
  }
  // The same content again is rolled back: no new version and no history.
  let same = false;
  await ctx.db
    .transaction(async (tx) => {
      await updateDocument(tx, {
        orgId,
        documentId: id,
        changes,
        content,
        rateBase,
        version: stored.version,
        credits: linksOf(credits),
      });
      const written = await viewOf(tx, orgId, id, kind);
      same = contentShown(written) === contentShown(stored);
      if (same) tx.rollback();
    })
    .catch((e) => {
      if (!same) throw e;
    });
  if (same) return;
  await recordDocumentActivity(ctx, {
    kind,
    id,
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    payload: {
      fields: Object.keys(header),
      lines: true,
      ...(credits && { credits: credits.length }),
    },
  });
}

/**
 * Writes one new document and, when it is new, its history; a bill also gets
 * its "Possibly the same as" card. A sale draft sent again takes the new content.
 */
export async function makeDocument(
  ctx: ExecutionContext,
  input: {
    kind: Kind;
    document: NewContent;
    /** The form's attempt: a second save of the same open form gives the first document. */
    attemptId?: string;
    credits?: Credits;
    paidOn?: string | null;
    fileId?: string;
    issue: boolean;
  },
) {
  const { kind, document, credits, issue } = input;
  const { orgId } = ctx.principal;
  const key = input.attemptId ? `form:${input.attemptId}` : undefined;
  // A credit's file is given under the organisation's turn, which comes before
  // the row lock on the credited bill that `createSale` takes.
  if (input.fileId && kind === "supplier_credit") {
    await takeOrgTurn(ctx.db, orgId);
  }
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
          credits: linksOf(credits),
          issue,
          now: ctx.now(),
        });
  if (!made.created) {
    if (!issue && takesResend(kind)) {
      await bringDraftTo(ctx, kind, made.id, document, credits);
    }
    return made;
  }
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
