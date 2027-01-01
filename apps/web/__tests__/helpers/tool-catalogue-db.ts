import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { numberColumns } from "@/lib/books";
import {
  organisations,
  contacts,
  documents,
  documentLines,
  documentLineTaxes,
} from "@opentab/db/schema";
import { SALE, type SaleStatus } from "./sale-rows";
import type { Db } from "@opentab/db";
import {
  buildContext,
  CapabilityError,
  execute,
  registry,
  type CapabilityName,
  type ExecutionContext,
} from "@/lib/capabilities";
import type { Role } from "@/lib/permissions";

export const ORG_A = "11111111-1111-4111-8111-111111111111";
export const ORG_B = "22222222-2222-4222-8222-222222222222";

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/** PGlite database with two organisations (A and B), both in EUR. */
export async function setupToolDb() {
  const { db, teardown } = await createTestDb();
  await db.insert(organisations).values([
    testOrg({
      id: ORG_A,
      name: "Org A",
      slug: "org-a",
      defaultCurrency: "EUR",
    }),
    testOrg({
      id: ORG_B,
      name: "Org B",
      slug: "org-b",
      defaultCurrency: "EUR",
    }),
  ]);
  return { db, teardown };
}

/** Context builder in the shape the tool tests use. */
export function buildToolContext(input: {
  userId: string;
  locale: string;
  orgId: string;
  countryCode: string;
  baseCurrency: string;
  role: Role;
  timeZone?: string | null;
  defaultTimeZone?: string | null;
  now?: () => Date;
  db?: Db;
  channel?: ExecutionContext["channel"];
}): ExecutionContext {
  return buildContext({
    principal: {
      orgId: input.orgId,
      userId: input.userId,
      role: input.role,
      demo: false,
    },
    channel: input.channel,
    actor:
      input.channel === "agent"
        ? { kind: "agent", threadId: null }
        : input.channel === "mcp"
          ? { kind: "mcp_client", clientId: "client-1" }
          : undefined,
    countryCode: input.countryCode,
    baseCurrency: input.baseCurrency,
    locale: input.locale,
    timeZone: input.timeZone,
    defaultTimeZone: input.defaultTimeZone,
    now: input.now,
    db: input.db as Db,
  });
}

/** Runs a registered query; returns its data, throws a CapabilityError. */
export async function runCatalogueTool(
  name: string,
  ctx: ExecutionContext,
  input: unknown,
): Promise<unknown> {
  const result = await execute(name as CapabilityName, input, ctx);
  if (!result.ok) {
    throw new CapabilityError(
      result.error.code,
      `${result.error.code}: ${result.error.message}`,
    );
  }
  return result.data;
}

/** Every query the chat's named tools serve. */
const agentTools = registry.capabilities.filter(
  (c) => c.effect === "read" && c.surfaces.includes("agent"),
);

/** The insight tools: figures plus `meta`, on every surface. */
export const catalogueTools = agentTools.filter((c) => c.entity === "insight");

export function ctxFor(
  db: TestDb,
  orgId: string,
  now = "2026-07-15T12:00:00Z",
  timeZone = "UTC",
) {
  return buildToolContext({
    userId: "33333333-3333-4333-8333-333333333333",
    locale: "en",
    orgId,
    countryCode: "GR",
    baseCurrency: "EUR",
    role: "owner",
    timeZone,
    now: () => new Date(now),
    db: db as unknown as Db,
  });
}

export async function addContact(db: TestDb, orgId: string, name: string) {
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: name })
    .returning();
  return c.id;
}

let seq = 0;

const cents = (s: string) => Math.round(Number(s) * 100);
const money = (c: number) => (c / 100).toFixed(2);

/**
 * One document with a single line and its VAT row. The old status numbers map
 * to the record statuses: draft stays draft, cancelled becomes void, the rest
 * are issued; what was paid is the gross `total` less the old open `balance`,
 * and a paid invoice is paid in full whatever its balance said.
 */
async function addSaleDoc(
  db: TestDb,
  v: {
    orgId: string;
    contactId: string;
    contactName?: string;
    issueDate: string;
    status: SaleStatus;
    total: string;
    subtotal?: string;
    taxAmount?: string;
    balance?: string;
    dueDate?: string | null;
    currencyCode?: string;
    exchangeRate?: string;
    kind: "invoice" | "credit_note";
    number: string;
    reason?: string;
    statusMapped: string;
    paidTotal: string;
  },
) {
  const vat = v.taxAmount ?? "0.00";
  const exclusive = v.subtotal ?? money(cents(v.total) - cents(vat));
  const [doc] = await db
    .insert(documents)
    .values({
      orgId: v.orgId,
      kind: v.kind,
      direction: "sale",
      typeCode: v.kind === "invoice" ? "380" : "381",
      origin: "manual",
      issuer: "opentab",
      status: v.statusMapped,
      ...numberColumns(v.number),
      contactId: v.contactId,
      counterpartyName: v.contactName ?? "Client",
      issueDate: v.issueDate,
      dueDate: v.kind === "invoice" ? (v.dueDate ?? null) : null,
      currencyCode: v.currencyCode ?? "EUR",
      exchangeRate: v.exchangeRate ?? "1.000000",
      amountsMode: "recorded",
      lineNetTotal: exclusive,
      taxExclusiveTotal: exclusive,
      vatTotal: vat,
      taxInclusiveTotal: v.total,
      payableTotal: v.total,
      paidTotal: v.paidTotal,
      reason: v.reason ?? null,
    })
    .returning();
  const [line] = await db
    .insert(documentLines)
    .values({
      orgId: v.orgId,
      documentId: doc.id,
      position: 1,
      name: "Service",
      quantity: "1",
      unitPrice: exclusive,
      netAmount: exclusive,
    })
    .returning();
  const rate =
    cents(exclusive) > 0
      ? ((cents(vat) / cents(exclusive)) * 100).toFixed(4)
      : "0.0000";
  await db.insert(documentLineTaxes).values({
    orgId: v.orgId,
    documentId: doc.id,
    lineId: line.id,
    taxType: "vat",
    categoryCode: cents(vat) > 0 ? "S" : "Z",
    rate,
    baseAmount: exclusive,
    amount: vat,
  });
  return doc.id;
}

/** Invoice with gross `total`; `balance` defaults to the total. */
export async function addInvoice(
  db: TestDb,
  v: {
    orgId: string;
    contactId: string;
    contactName?: string;
    issueDate: string;
    status: SaleStatus;
    total: string;
    subtotal?: string;
    taxAmount?: string;
    balance?: string;
    dueDate?: string | null;
    currencyCode?: string;
    exchangeRate?: string;
  },
) {
  seq += 1;
  return addSaleDoc(db, {
    ...v,
    kind: "invoice",
    number: `T-${seq}`,
    statusMapped:
      v.status === SALE.DRAFT
        ? "draft"
        : v.status === SALE.CANCELLED
          ? "void"
          : "issued",
    paidTotal:
      v.status === SALE.PAID
        ? v.total
        : money(cents(v.total) - cents(v.balance ?? v.total)),
  });
}

export async function addCreditNote(
  db: TestDb,
  v: {
    orgId: string;
    contactId: string;
    issueDate: string;
    status: SaleStatus;
    total: string;
    taxAmount?: string;
    contactName?: string;
  },
) {
  seq += 1;
  await addSaleDoc(db, {
    ...v,
    kind: "credit_note",
    number: `CN-T-${seq}`,
    reason: "return",
    statusMapped:
      v.status === SALE.DRAFT
        ? "draft"
        : v.status === SALE.CANCELLED
          ? "void"
          : "issued",
    paidTotal: "0.00",
  });
}

export { SALE as INVOICE_STATUS, SALE as CREDIT_NOTE_STATUS };
