import { MydataInboundError } from "./errors";
import type { XmlNode } from "./xml-tree";

export type ObjectValue =
  | string
  | ObjectValue[]
  | { [key: string]: ObjectValue };

/** Namespaces a `RequestedDoc` page may use (AADE spells "Classificaton" so). */
export const REQUESTED_DOC_NAMESPACES: ReadonlySet<string> = new Set([
  "http://www.aade.gr/myDATA/invoice/v1.0",
  "https://www.aade.gr/myDATA/incomeClassificaton/v1.0",
  "https://www.aade.gr/myDATA/expensesClassificaton/v1.0",
  "https://www.aade.gr/myDATA/paymentMethod/v1.0",
]);

/** Element names that may appear in an error path. Names from the body never do. */
const KNOWN_PATH_NAMES: ReadonlySet<string> = new Set([
  "RequestedDoc",
  "continuationToken",
  "invoicesDoc",
  "invoice",
  "cancelledInvoicesDoc",
  "cancelledInvoice",
  "incomeClassificationsDoc",
  "incomeInvoiceClassification",
  "expensesClassificationsDoc",
  "expensesInvoiceClassification",
  "paymentMethodsDoc",
  "paymentMethods",
]);

/** At most three levels deep, unknown names shown as `?`. */
function safePath(names: string[]): string {
  return names
    .slice(0, 3)
    .map((n) => (KNOWN_PATH_NAMES.has(n) ? n : "?"))
    .join(".");
}

function convert(
  node: XmlNode,
  allowed: ReadonlySet<string>,
  names: string[],
): ObjectValue {
  if (!allowed.has(node.ns)) {
    throw new MydataInboundError("invalid_document", {
      paths: [safePath(names)],
    });
  }
  if (node.children.length === 0) return node.text;

  // No prototype, so an element named `__proto__` is just another key.
  const out: { [key: string]: ObjectValue } = Object.create(null);
  for (const child of node.children) {
    const value = convert(child, allowed, [...names, child.name]);
    const existing = out[child.name];
    if (existing === undefined) {
      out[child.name] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      out[child.name] = [existing, value];
    }
  }
  return out;
}

/**
 * Turns an element tree into plain values: a leaf becomes its text, a parent
 * becomes an object, repeated siblings become arrays. Every element must be in
 * one of the allowed namespaces, checked by resolved URI and never by prefix.
 * A single child in a list position stays a single value; the schema layer
 * normalises it.
 */
export function treeToObject(
  node: XmlNode,
  allowedNamespaces: ReadonlySet<string> = REQUESTED_DOC_NAMESPACES,
): ObjectValue {
  return convert(node, allowedNamespaces, [node.name]);
}
