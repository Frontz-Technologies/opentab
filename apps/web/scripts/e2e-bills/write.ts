import { eq } from "drizzle-orm";
import { files, orgMemberships, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  attachFile,
  createBill,
  createDocument,
  Money,
  type NewDocument,
} from "../../lib/books";
import type { E2eBill, E2eOwner } from "./types";

async function orgOf(db: Db, owner: E2eOwner): Promise<string> {
  if ("orgId" in owner) return owner.orgId;
  const [member] = await db
    .select({ orgId: orgMemberships.orgId })
    .from(users)
    .innerJoin(orgMemberships, eq(orgMemberships.userId, users.id))
    .where(eq(users.email, owner.email));
  if (!member) throw new Error("[e2e seed] test user has no organisation");
  return member.orgId;
}

function documentOf(orgId: string, bill: E2eBill): NewDocument {
  const net = new Money(bill.net).abs().toFixed(2);
  const vat = new Money(bill.vat ?? "0").abs();
  const rate = bill.rate ?? (vat.isZero() ? "0.00" : "24.00");
  return {
    orgId,
    kind: bill.net.startsWith("-") ? "supplier_credit" : "bill",
    origin: bill.origin ?? "manual",
    ...(bill.origin === "integration" && { integration: "mydata" }),
    counterpartyName: bill.supplier,
    counterpartyTaxId: bill.supplierTaxId ?? null,
    number: bill.number || null,
    issueDate: bill.date,
    currencyCode: "EUR",
    content: {
      mode: "recorded",
      lines: [
        {
          name: "Item",
          quantity: "1",
          unitPrice: net,
          netAmount: net,
          taxes: [
            {
              taxType: "vat",
              categoryCode: Number(rate) === 0 ? "Z" : "S",
              rate,
              baseAmount: net,
              amount: vat.toFixed(2),
            },
          ],
        },
      ],
    },
  };
}

async function storeFile(
  db: Db,
  orgId: string,
  file: NonNullable<E2eBill["file"]>,
): Promise<string> {
  const [row] = await db
    .insert(files)
    .values({
      orgId,
      storageKey: file.storageKey,
      sha256: file.sha256.repeat(64),
      mimeType: "application/pdf",
      size: 10,
      originalName: file.name,
    })
    .returning({ id: files.id });
  return row.id;
}

/** Books the bills through the product's own writers; returns their ids in order. */
export async function seedBills(
  db: Db,
  owner: E2eOwner,
  bills: E2eBill[],
): Promise<string[]> {
  const orgId = await orgOf(db, owner);
  const ids: string[] = [];
  for (const bill of bills) {
    const id = await db.transaction(async (tx) => {
      const document = documentOf(orgId, bill);
      const made =
        document.kind === "bill"
          ? await createBill(tx, { document })
          : await createDocument(tx, document);
      if (bill.file) {
        await attachFile(tx, {
          orgId,
          documentId: made.id,
          fileId: await storeFile(tx, orgId, bill.file),
          provenance: "manual",
        });
      }
      return made.id;
    });
    ids.push(id);
  }
  return ids;
}
