import type { z } from "zod";
import { MydataInboundError } from "./errors";
import {
  cancelledInvoiceSchema,
  continuationSchema,
  expensesClassificationDocSchema,
  incomeClassificationDocSchema,
  paymentMethodDocSchema,
} from "./schema-events";
import { invoiceSchema } from "./schema-invoice";
import { isBlank, isoDate, markString } from "./schema-common";
import { AMOUNT_REASONS, type AmountReason } from "./xsd-numbers";
import { treeToObject, type ObjectValue } from "./tree-to-object";
import type {
  Continuation,
  RejectedRecord,
  RequestedDocList,
  RequestedDocPage,
} from "./types";
import { parseXmlTree, type XmlNode } from "./xml-tree";

const INVOICE_NAMESPACE = "http://www.aade.gr/myDATA/invoice/v1.0";

type ObjectMap = { [key: string]: ObjectValue };

function isObjectMap(value: unknown): value is ObjectMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidDocument(path: string): never {
  throw new MydataInboundError("invalid_document", { paths: [path] });
}

function pathOf(issuePath: PropertyKey[]): string {
  return issuePath
    .map((p) => (typeof p === "number" ? `[${p}]` : String(p)))
    .join(".")
    .replace(/\.\[/g, "[");
}

/** The issue date of a raw invoice, when it is a valid date. */
function issueDateOf(raw: unknown): string | null {
  if (!isObjectMap(raw) || !isObjectMap(raw.invoiceHeader)) return null;
  const parsed = isoDate.safeParse(raw.invoiceHeader.issueDate);
  return parsed.success ? parsed.data : null;
}

/** The amount reason code an issue carries, or null for any other failure. */
function amountReasonOf(issue: z.core.$ZodIssue): AmountReason | null {
  if (issue.code !== "custom") return null;
  return AMOUNT_REASONS.find((r) => r === issue.message) ?? null;
}

/** Turns a `ResponseDoc` (operational error) into an `aade_error` with codes only. */
function aadeError(root: XmlNode): never {
  // ResponseDoc / response / errors / error / code
  const codes = root.children
    .flatMap((response) => response.children)
    .flatMap((errors) => errors.children)
    .flatMap((error) => error.children)
    .filter((field) => field.name === "code")
    .map((field) => field.text.trim())
    .filter((code) => /^\d{1,6}$/.test(code))
    .map(Number);
  throw new MydataInboundError("aade_error", { aadeCodes: codes });
}

function readContinuation(root: ObjectMap): Continuation | null {
  const raw = root.continuationToken;
  if (raw === undefined || isBlank(raw)) return null;
  const parsed = continuationSchema.safeParse(raw);
  if (!parsed.success) invalidDocument("continuationToken");
  return parsed.data;
}

interface ListSpec<S extends z.ZodType> {
  list: RequestedDocList;
  container: string;
  item: string;
  schema: S;
}

/** Validates each record of one list on its own; bad ones go to `rejected`. */
function readList<S extends z.ZodType>(
  root: ObjectMap,
  spec: ListSpec<S>,
  rejected: RejectedRecord[],
): z.output<S>[] {
  const container = root[spec.container];
  if (
    container !== undefined &&
    !isBlank(container) &&
    !isObjectMap(container)
  ) {
    invalidDocument(spec.container);
  }
  // A blank record (`<invoice/>`) is kept, so it lands in `rejected`.
  const found = isObjectMap(container) ? container[spec.item] : undefined;
  const items: unknown[] =
    found === undefined ? [] : Array.isArray(found) ? found : [found];
  const good: z.output<S>[] = [];
  items.forEach((raw, index) => {
    try {
      const parsed = spec.schema.safeParse(raw);
      if (parsed.success) {
        good.push(parsed.data);
        return;
      }
      const markCandidate = isObjectMap(raw)
        ? (raw.mark ?? raw.invoiceMark)
        : undefined;
      const mark = markString.safeParse(markCandidate);
      const issueDate = issueDateOf(raw);
      const byPath = new Map<string, AmountReason | null>();
      for (const issue of parsed.error.issues) {
        const path = pathOf(issue.path);
        // One entry per path; a reason code replaces a null from an earlier issue.
        if (!byPath.get(path)) byPath.set(path, amountReasonOf(issue));
      }
      rejected.push({
        list: spec.list,
        index,
        mark: mark.success ? mark.data : null,
        paths: [...byPath.keys()],
        reasons: [...byPath.values()],
        ...(issueDate ? { issueDate } : {}),
      });
    } catch {
      // Safety net: whatever went wrong, only this record is set aside. The
      // exception is dropped, since its message can hold text from the body.
      rejected.push({
        list: spec.list,
        index,
        mark: null,
        paths: [],
        reasons: [],
      });
    }
  });
  return good;
}

/**
 * Parses one `RequestedDoc` page. The page fails (a `MydataInboundError`) for
 * unsafe or malformed XML, a wrong namespace or root, and a broken
 * continuation token. A record that breaks the types is set aside in
 * `rejected` and the rest of the page still parses. Nothing else is ever
 * thrown: an unexpected exception becomes `invalid_document` with no cause,
 * so no text from the body can leak through its message or stack.
 */
export function parseRequestedDoc(body: Buffer): RequestedDocPage {
  try {
    return parsePage(body);
  } catch (err) {
    if (err instanceof MydataInboundError) throw err;
    throw new MydataInboundError("invalid_document");
  }
}

function parsePage(body: Buffer): RequestedDocPage {
  const tree = parseXmlTree(body);

  if (tree.name === "ResponseDoc" && tree.ns === "") aadeError(tree);
  if (tree.name !== "RequestedDoc" || tree.ns !== INVOICE_NAMESPACE) {
    invalidDocument("?");
  }

  const root = treeToObject(tree);
  // A page with no children at all is an empty page.
  if (!isObjectMap(root)) {
    if (isBlank(root)) return emptyPage();
    invalidDocument("RequestedDoc");
  }

  const rejected: RejectedRecord[] = [];
  const continuation = readContinuation(root);
  return {
    continuation,
    invoices: readList(
      root,
      {
        list: "invoices",
        container: "invoicesDoc",
        item: "invoice",
        schema: invoiceSchema,
      },
      rejected,
    ),
    cancelledInvoices: readList(
      root,
      {
        list: "cancelledInvoices",
        container: "cancelledInvoicesDoc",
        item: "cancelledInvoice",
        schema: cancelledInvoiceSchema,
      },
      rejected,
    ),
    incomeClassifications: readList(
      root,
      {
        list: "incomeClassifications",
        container: "incomeClassificationsDoc",
        item: "incomeInvoiceClassification",
        schema: incomeClassificationDocSchema,
      },
      rejected,
    ),
    expensesClassifications: readList(
      root,
      {
        list: "expensesClassifications",
        container: "expensesClassificationsDoc",
        item: "expensesInvoiceClassification",
        schema: expensesClassificationDocSchema,
      },
      rejected,
    ),
    paymentMethods: readList(
      root,
      {
        list: "paymentMethods",
        container: "paymentMethodsDoc",
        item: "paymentMethods",
        schema: paymentMethodDocSchema,
      },
      rejected,
    ),
    rejected,
  };
}

function emptyPage(): RequestedDocPage {
  return {
    continuation: null,
    invoices: [],
    cancelledInvoices: [],
    incomeClassifications: [],
    expensesClassifications: [],
    paymentMethods: [],
    rejected: [],
  };
}
