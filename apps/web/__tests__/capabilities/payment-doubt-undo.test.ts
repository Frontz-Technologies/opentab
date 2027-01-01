import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { documentFlags } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { recordAutomaticPayment } from "@/lib/books";
import { createDocument } from "../books/writer-fixtures";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";

// A "payment doubted" card goes when the capability that undoes its payment runs.

const execute = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("bill", { surfaces: ["web"] }),
    ...paymentCapabilities({ surfaces: ["web"] }),
  ] as never),
);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
});
afterAll(async () => teardown());

async function doubted() {
  const test = db as Parameters<typeof createDocument>[0];
  const id = await createDocument(test, ORG, "bill", {});
  const paid = await recordAutomaticPayment(db, {
    orgId: ORG,
    documentId: id,
    paid: { origin: "file", proof: "PAID", today: "2099-01-01" },
  });
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId: ORG,
      kind: "payment_doubted",
      documentId: id,
      detailJson: { paymentId: paid!.paymentId },
    })
    .returning();
  const status = async () =>
    (
      await db.select().from(documentFlags).where(eq(documentFlags.id, flag.id))
    )[0].status;
  return { id, paymentId: paid!.paymentId, status };
}

describe("undoing a doubted payment", () => {
  it.each<[string, (d: { id: string; paymentId: string }) => object]>([
    ["void_payment", (d) => ({ id: d.paymentId })],
    ["update_bill", (d) => ({ id: d.id, paidOn: null })],
  ])("%s resolves the card", async (name, input) => {
    const d = await doubted();
    expect(await d.status()).toBe("open");
    const out = await execute(name as never, input(d) as never, ctxFor(db));
    expect(out).toMatchObject({ ok: true });
    expect(await d.status()).toBe("resolved");
  });
});
