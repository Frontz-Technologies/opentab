import { z } from "zod";
import {
  InvalidContentError,
  ReplayedDocumentError,
  convertQuote,
} from "@/lib/books";
import { ACTIVITY_TYPE, documentActSchema } from "@/lib/entities";
import { defineCapability, type Capability } from "../../core/define";
import { todayFor } from "../../core/context";
import { recordDocumentActivity } from "./activity";
import { refuse, translate } from "./errors";
import { previewOf } from "./facts";

function convertQuoteCapability(surfaces: Capability["surfaces"]) {
  return defineCapability({
    ...previewOf("quote"),
    entity: "quote",
    effect: "write",
    risk: "R1",
    permission: "books.write",
    surfaces,
    name: "convert_quote",
    operation: "act",
    action: "convert",
    target: "record",
    title: "Convert quote",
    description:
      "Makes a draft invoice from an accepted quote and marks the quote converted. A second call answers the same invoice.",
    input: documentActSchema,
    output: z.object({ invoiceId: z.uuid(), created: z.boolean() }),
    revalidate: () => [
      { path: "/quotes", layout: true },
      { path: "/invoices", layout: true },
    ],
    handler: async (ctx, input) => {
      try {
        const { invoiceId, created } = await convertQuote(ctx.db, {
          orgId: ctx.principal.orgId,
          documentId: input.id,
          version: input.version,
          issueDate: todayFor(ctx),
          now: ctx.now(),
        });
        if (created) {
          await recordDocumentActivity(ctx, {
            kind: "quote",
            id: input.id,
            type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
            payload: { action: "convert" },
          });
          await recordDocumentActivity(ctx, {
            kind: "invoice",
            id: invoiceId,
            type: ACTIVITY_TYPE.DOCUMENT_CREATED,
          });
        }
        return { invoiceId, created };
      } catch (e) {
        // The quote's rate is from before the company's currency changed, and
        // a quote cannot be edited: the way out is a new quote.
        if (
          e instanceof InvalidContentError &&
          e.code === "exchange_rate_invalid"
        ) {
          throw refuse("quote_rate_outdated");
        }
        // The deleted document is the invoice, so the next action is restore_invoice.
        throw translate(
          e,
          e instanceof ReplayedDocumentError ? "invoice" : "quote",
        );
      }
    },
  });
}

/** The conversion, offered on the surfaces of the quote. */
export function convertCapabilities(surfaces: Capability["surfaces"]) {
  return [convertQuoteCapability(surfaces)] as Capability[];
}
