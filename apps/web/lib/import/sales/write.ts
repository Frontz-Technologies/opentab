import { and, eq, inArray, ne, or } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createDocumentOnce, Money } from "@/lib/books";
import { saleAmounts } from "./amounts";
import { headerConflict, type SaleGroup } from "./group";
import { saleDocument, unreadableField, type SaleKind } from "./input";
import { contactFor, type ContactIndex, type SavedContact } from "./contacts";
import { SaleRefused } from "./refusal";

export interface SaleWrite {
  orgId: string;
  kind: SaleKind;
  group: SaleGroup;
  key: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  createContacts: boolean;
  index: ContactIndex;
}

export interface SaleWritten {
  outcome: "created" | "exists";
  id: string;
  added?: SavedContact;
}

const cols = {
  id: documents.id,
  number: documents.number,
  issueDate: documents.issueDate,
  currencyCode: documents.currencyCode,
  payableTotal: documents.payableTotal,
};

type StoredRow = NonNullable<Awaited<ReturnType<typeof byKey>>>;

const CTRL = /[\u0000-\u001f\u007f]/g;

const labelOf = (group: SaleGroup) =>
  String(group.number ?? group.lines[0].itemName ?? "").replace(CTRL, "");

async function byKey(tx: Db, { orgId, key }: SaleWrite) {
  const [row] = await tx
    .select(cols)
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.importIdempotencyKey, key)),
    );
  return row;
}

/** Compares the number with the written, upper and lower case spelling using "in", so the unique index on the number is used. */
async function byNumber(tx: Db, { orgId, kind }: SaleWrite, number: string) {
  const variants = [number, number.toUpperCase(), number.toLowerCase()];
  const [row] = await tx
    .select(cols)
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, kind),
        inArray(documents.number, variants),
        or(ne(documents.issuer, "external"), ne(documents.status, "void")),
      ),
    );
  return row;
}

async function neededContact(tx: Db, input: SaleWrite) {
  const { index, orgId, createContacts, group } = input;
  const name = String(group.header.contactName);
  const client = {
    name,
    taxId: group.header.contactVatNumber as string | undefined,
  };
  const found = await contactFor(tx, index, orgId, client, createContacts);
  if (!("refused" in found)) return found;
  const { names } = found;
  const fail = {
    ambiguous: ["errorContactAmbiguous", { name, contacts: names.join(", ") }],
    taxIdDiffers: ["errorContactTaxIdDiffers", { name, contact: names[0] }],
    taxIdsInFile: ["errorContactTaxIdsInFile", { name }],
    taxIdUnreadable: ["errorContactTaxIdUnreadable", { name }],
    notFound: ["errorContactNotCreated", {}],
  } as const;
  const [key, values] = fail[found.refused];
  throw new SaleRefused(key, values);
}

function alreadyThere(stored: StoredRow, input: SaleWrite): SaleWritten {
  const same =
    input.group.number === null ||
    (stored.issueDate === input.group.header.issueDate &&
      stored.currencyCode === input.group.header.currencyCode &&
      new Money(stored.payableTotal).eq(String(input.group.header.total)));
  if (same) return { outcome: "exists", id: stored.id };
  throw new SaleRefused("errorNumberTaken", {
    number: stored.number ?? labelOf(input.group),
    date: stored.issueDate,
    total: stored.payableTotal,
  });
}

/** Saves one imported document in the caller's transaction: creates it, answers with the stored row when it is already there, or throws SaleRefused. */
export async function writeSale(
  tx: Db,
  input: SaleWrite,
): Promise<SaleWritten> {
  const { group, pricesIncludeTax } = input;
  const label = labelOf(group);

  const bad = unreadableField(group);
  if (bad !== null)
    throw new SaleRefused("errorTextInvalid", { number: label, field: bad });

  const conflict = headerConflict(group);
  if (conflict !== null)
    throw new SaleRefused("errorHeaderDiffers", {
      number: label,
      field: conflict,
    });

  const amounts = saleAmounts(
    group.lines as { quantity: string; unitPrice: string; taxRate: string }[],
    String(group.header.total),
    String(group.header.currencyCode),
    pricesIncludeTax,
  );
  if (!amounts.ok) {
    if (amounts.fitsOtherWay)
      throw new SaleRefused(
        pricesIncludeTax ? "errorTotalFitsWithoutVat" : "errorTotalFitsWithVat",
        { number: label },
      );
    throw new SaleRefused("errorTotalDiffers", {
      number: label,
      fileTotal: String(group.header.total),
      linesTotal: amounts.linesTotal,
    });
  }

  let stored = await byKey(tx, input);
  if (!stored && group.number !== null)
    stored = await byNumber(tx, input, group.number);
  if (stored) return alreadyThere(stored, input);

  const contact = await neededContact(tx, input);

  const made = await createDocumentOnce(
    tx,
    saleDocument({ ...input, amounts: amounts.lines, contactId: contact.id }),
  );
  if (made.created)
    return { outcome: "created", id: made.id, added: contact.added };

  const winner = await byKey(tx, input);
  return { ...alreadyThere(winner!, input), added: contact.added };
}
