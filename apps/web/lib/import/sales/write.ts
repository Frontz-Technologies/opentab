import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createDocumentOnce, Money } from "@/lib/books";
import { saleAmounts } from "./amounts";
import { headerConflict, type SaleGroup } from "./group";
import {
  blankCell,
  saleDocument,
  unreadableField,
  type SaleKind,
} from "./input";
import {
  contactFor,
  type ContactIndex,
  type Refusal,
  type SavedContact,
} from "./contacts";
import { linkCredit, linkMissing } from "./credit";
import { SaleRefused } from "./refusal";
import { cellText } from "../core/cell-text";

export interface SaleWrite {
  orgId: string;
  kind: SaleKind;
  group: SaleGroup;
  key: string;
  exchangeRate: string;
  rateBase?: string;
  pricesIncludeTax: boolean;
  createContacts: boolean;
  index: ContactIndex;
  numbers: NumberIndex;
  /** The invoices a credit note can name; empty for an invoice import. */
  invoices: NumberIndex;
}

export interface SaleWritten {
  outcome: "created" | "exists";
  id: string;
  added?: SavedContact;
  /** The new document for the index, when one was created with a number. */
  saved?: SavedSale;
}

type SavedSale = {
  id: string;
  number: string | null;
  issueDate: string;
  currencyCode: string;
  payableTotal: string;
  issuer: string;
  status: string;
};

// Keys: every stored number as stored, plus its lower case when that is free;
// findNumber looks a number up exact first, then in lower case.
export type NumberIndex = Map<string, SavedSale>;

const cols = {
  id: documents.id,
  number: documents.number,
  issueDate: documents.issueDate,
  currencyCode: documents.currencyCode,
  payableTotal: documents.payableTotal,
  issuer: documents.issuer,
  status: documents.status,
};

type StoredRow = NonNullable<Awaited<ReturnType<typeof byKey>>>;

/** Puts a saved number in the index: its lower case when that key is free, then the exact spelling. */
export function addNumber(numbers: NumberIndex, saved: SavedSale): void {
  if (saved.number === null) return;
  const key = saved.number.toLowerCase();
  if (!numbers.has(key)) numbers.set(key, saved);
  numbers.set(saved.number, saved);
}

/** Looks a file number up in the index: the exact spelling first, then the lower case. */
function findNumber(
  numbers: NumberIndex,
  number: string,
): SavedSale | undefined {
  return numbers.get(number) ?? numbers.get(number.toLowerCase());
}

/**
 * The exact spelling wins; several lower-case matches give undefined, so the
 * row never links to a guess.
 */
function findInvoice(
  numbers: NumberIndex,
  number: string,
): SavedSale | undefined {
  const exact = numbers.get(number);
  if (exact !== undefined && exact.number === number) return exact;
  const lower = number.toLowerCase();
  let found: SavedSale | undefined;
  for (const saved of numbers.values()) {
    if (saved.number === null || saved.number.toLowerCase() !== lower) continue;
    if (found !== undefined && found.id !== saved.id) return undefined;
    found = saved;
  }
  return found;
}

/**
 * The organisation's document numbers, read once per run. The unique index
 * knows "Inv-1" and "INV-1" as two numbers; a file means one.
 */
export async function loadNumberIndex(
  db: Db,
  orgId: string,
  kind: SaleKind,
): Promise<NumberIndex> {
  const rows = await db
    .select(cols)
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, kind),
        isNotNull(documents.number),
        or(ne(documents.issuer, "external"), ne(documents.status, "void")),
      ),
    );
  const index: NumberIndex = new Map();
  for (const row of rows) addNumber(index, row);
  return index;
}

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

async function neededContact(tx: Db, input: SaleWrite) {
  const { index, orgId, createContacts, group } = input;
  const name = String(group.header.contactName);
  const client = {
    name,
    taxId: group.header.contactVatNumber as string | undefined,
  };
  const found = await contactFor(tx, index, orgId, client, createContacts);
  if (!("refused" in found)) return found;
  const { key, values } = contactRefusal(name, found);
  throw new SaleRefused(key, values);
}

/** The message of a row its contact refuses. */
export function contactRefusal(
  name: string,
  { refused, names }: { refused: Refusal; names: string[] },
) {
  const fail = {
    ambiguous: ["errorContactAmbiguous", { name, contacts: names.join(", ") }],
    taxIdDiffers: ["errorContactTaxIdDiffers", { name, contact: names[0] }],
    taxIdsInFile: ["errorContactTaxIdsInFile", { name }],
    taxIdUnreadable: ["errorContactTaxIdUnreadable", { name }],
    notFound: ["errorContactUnknown", { name }],
  } as const;
  const [key, values] = fail[refused];
  return { key, values };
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

/** The answer of a stored document: `alreadyThere`, plus the link a credit note gains when its row now names its invoice. */
async function existsAnswer(
  tx: Db,
  stored: StoredRow,
  input: SaleWrite,
): Promise<SaleWritten> {
  const answer = alreadyThere(stored, input);
  const parent =
    input.kind === "credit_note"
      ? cellText(input.group.header.parentInvoiceNumber)
      : "";
  if (parent !== "")
    await linkMissing(tx, {
      orgId: input.orgId,
      creditId: stored.id,
      creditIssuer: stored.issuer,
      creditStatus: stored.status,
      invoiceId: findInvoice(input.invoices, parent)?.id,
      invoiceNumber: parent,
    });
  return answer;
}

/** The cell checks of one group, in order: blank required cells, header agreement, positive quantities, due dates not before the issue date. */
function checkCells(group: SaleGroup): void {
  const blank = blankCell(group);
  if (blank !== null)
    throw new SaleRefused("errorBlankCell", {
      row: String(blank.row),
      field: blank.field,
    });

  const conflict = headerConflict(group);
  if (conflict !== null)
    throw new SaleRefused("errorHeaderDiffers", {
      number: labelOf(group),
      field: conflict,
    });

  for (let i = 0; i < group.lines.length; i++) {
    if (!(Number(group.lines[i].quantity) > 0))
      throw new SaleRefused("errorQuantityNotPositive", {
        row: String(group.rowNumbers[i]),
      });
  }

  const issueDate = cellText(group.header.issueDate);
  for (let i = 0; i < group.lines.length; i++) {
    const due = cellText(group.lines[i].dueDate);
    if (due !== "" && due < issueDate)
      throw new SaleRefused("errorDueBeforeIssue", {
        row: String(group.rowNumbers[i]),
      });
  }
}

/** The answer of a document that was just created: its id, the added contact, and the saved row for the number index. */
function createdAnswer(
  id: string,
  input: SaleWrite,
  contact: { id: string; added?: SavedContact },
): SaleWritten {
  const { group } = input;
  return {
    outcome: "created",
    id,
    added: contact.added,
    ...(group.number === null
      ? {}
      : {
          saved: {
            id,
            number: group.number,
            issueDate: cellText(group.header.issueDate),
            currencyCode: cellText(group.header.currencyCode),
            payableTotal: cellText(group.header.total),
            // A numbered import is always an issued document of another system.
            issuer: "external",
            status: "issued",
          },
        }),
  };
}

/** Every check before the contact is asked: the amounts, and the stored document if there is one. */
export async function checkSale(tx: Db, input: SaleWrite) {
  const { group, pricesIncludeTax } = input;
  const label = labelOf(group);

  const bad = unreadableField(group);
  if (bad !== null)
    throw new SaleRefused("errorTextInvalid", { number: label, field: bad });

  checkCells(group);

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

  let stored: StoredRow | undefined = await byKey(tx, input);
  if (!stored && group.number !== null)
    stored = findNumber(input.numbers, group.number);
  return { stored, amounts };
}

/** Saves one imported document in the caller's transaction: creates it, answers with the stored row when it is already there, or throws SaleRefused. */
export async function writeSale(
  tx: Db,
  input: SaleWrite,
): Promise<SaleWritten> {
  const { group } = input;
  const { stored, amounts } = await checkSale(tx, input);
  if (stored) return await existsAnswer(tx, stored, input);

  const contact = await neededContact(tx, input);

  const made = await createDocumentOnce(tx, {
    ...saleDocument({
      ...input,
      amounts: amounts.lines,
      contactId: contact.id,
    }),
    rateBase: input.rateBase,
  });
  if (made.created) {
    const parent =
      input.kind === "credit_note"
        ? cellText(group.header.parentInvoiceNumber)
        : "";
    if (parent !== "")
      await linkCredit(tx, {
        orgId: input.orgId,
        creditId: made.id,
        invoiceId: findInvoice(input.invoices, parent)?.id,
        invoiceNumber: parent,
      });
    return createdAnswer(made.id, input, contact);
  }

  const winner = await byKey(tx, input);
  return { ...(await existsAnswer(tx, winner!, input)), added: contact.added };
}
