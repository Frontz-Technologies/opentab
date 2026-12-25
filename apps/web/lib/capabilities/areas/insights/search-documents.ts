import { z } from "zod";
import { cleanSearchQuery, searchDocuments } from "@/lib/documents";
import { REVENUE_BASIS } from "@/lib/reports";
import { syncCaveats } from "./connector-status";
import { metaSchema, buildMeta, type MetaSource } from "./meta";
import { sanitizeUntrusted, untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
import { CapabilityError } from "../../core/errors";

const MAX_LIMIT = 50;

const inputSchema = z.strictObject({
  query: z.string().min(2).max(64).optional(),
  types: z
    .array(z.enum(["expense", "invoice", "source"]))
    .min(1)
    .max(3)
    .optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(20),
  cursor: z.string().max(400).optional(),
});

const outputSchema = z.object({
  documents: z.array(
    z.object({
      type: z.enum(["expense", "invoice", "source"]),
      id: z.string(),
      /** Null for a source record without a date. */
      date: z.iso.date().nullable(),
      number: untrustedText(100).nullable(),
      counterparty: untrustedText(80).nullable(),
      /** Decimal string in `currency`; signed, so a credit note is negative. */
      amount: z.string().nullable(),
      currency: z.string().nullable(),
      foundIn: z.array(untrustedText(40)),
    }),
  ),
  page: z.object({
    limit: z.number().int(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
  }),
  query: z.object({ applied: untrustedText(64).nullable() }),
  meta: metaSchema,
});

export const searchDocumentsTool = defineCapability({
  name: "search_documents",
  entity: "insight",
  operation: "act",
  action: "search_documents",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Search documents",
  description:
    "Finds expenses, invoices and unmatched tax-office or mailbox records by text. The text (2 to 64 characters) is matched as part of a name, document number, tax number or, for expenses, description; case and Greek accents are ignored, so 'Αθήνα' finds 'ΑΘΗΝΑ'. " +
    "It matches the printed number, not a normalised one: 'TPY 12' will not find 'TPY0012'. Optional types, from and to (dates, inclusive). " +
    `Newest first, limit 1 to ${MAX_LIMIT} (default 20); when page.hasMore is true pass page.nextCursor as cursor for the next page. There is no total count. ` +
    "A document found in several places appears once, with foundIn. Documents that no connector has brought in yet cannot be found: read meta.caveats. meta.basis does not apply.",
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    // The text shown as `query.applied` is the text searched.
    const query =
      input.query === undefined
        ? undefined
        : cleanSearchQuery(sanitizeUntrusted(input.query, 64));
    if (query !== undefined && query.length < 2) {
      throw new CapabilityError(
        "invalid_input",
        "query must have at least 2 printable characters",
      );
    }
    if (input.from && input.to && input.from > input.to) {
      throw new CapabilityError("invalid_input", "from must not be after to");
    }
    const found = await searchDocuments(
      ctx.principal.orgId,
      {
        query,
        types: input.types,
        from: input.from,
        to: input.to,
        limit: input.limit,
        cursor: input.cursor,
      },
      ctx.db,
    );
    if (!found.ok) {
      throw new CapabilityError("invalid_input", "cursor is not valid");
    }

    const documents = found.documents.map((d) => ({
      type: d.type,
      id: d.id,
      date: d.date || null,
      number: d.number ? sanitizeUntrusted(d.number, 100) : null,
      counterparty: d.counterparty ? sanitizeUntrusted(d.counterparty) : null,
      amount: d.amount,
      currency: d.currency,
      foundIn: d.foundIn.map((s) => sanitizeUntrusted(s, 40)),
    }));
    const sources: MetaSource[] = [];
    for (const d of documents) {
      if (d.type === "expense" || d.type === "invoice") {
        sources.push({
          type: d.type,
          id: d.id,
          label: d.number ?? d.type,
        });
      }
    }
    return {
      documents,
      page: {
        limit: input.limit,
        hasMore: found.hasMore,
        nextCursor: found.nextCursor,
      },
      query: {
        applied:
          found.applied === null ? null : sanitizeUntrusted(found.applied, 64),
      },
      meta: await buildMeta(
        ctx,
        REVENUE_BASIS,
        sources,
        documents.length,
        await syncCaveats(ctx),
      ),
    };
  },
});
