import { readFileSync } from "node:fs";
import { join } from "node:path";

const NS = "http://www.aade.gr/myDATA/invoice/v1.0";

/** Reads a fixture file as a Buffer. */
export function fixture(name: string): Buffer {
  return readFileSync(join(__dirname, name));
}

/** `RequestedDoc` nested `depth` levels deep (the root counts as level 1). */
export function deepXml(depth: number): string {
  const inner = Array.from({ length: depth - 1 }, (_, i) => `<n${i}>`).join("");
  const close = Array.from(
    { length: depth - 1 },
    (_, i) => `</n${depth - 2 - i}>`,
  ).join("");
  return `<RequestedDoc xmlns="${NS}">${inner}${close}</RequestedDoc>`;
}

/** `RequestedDoc` with `nodes` empty children. */
export function wideXml(nodes: number): string {
  return `<RequestedDoc xmlns="${NS}">${"<a/>".repeat(nodes)}</RequestedDoc>`;
}

/** Classic entity-expansion bomb (DOCTYPE with nested entities). */
export function entityBombXml(): string {
  return [
    `<?xml version="1.0"?>`,
    `<!DOCTYPE RequestedDoc [`,
    `<!ENTITY a "aaaaaaaaaa">`,
    `<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">`,
    `<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">`,
    `]>`,
    `<RequestedDoc xmlns="${NS}"><x>&c;</x></RequestedDoc>`,
  ].join("\n");
}

/** A well-formed document padded with a comment so it is `bytes` long. */
export function oversizedBuffer(bytes: number): Buffer {
  const head = `<RequestedDoc xmlns="${NS}"><!--`;
  const tail = `--></RequestedDoc>`;
  const fill = Math.max(0, bytes - head.length - tail.length);
  return Buffer.from(head + "a".repeat(fill) + tail, "utf8");
}

/** Replaces the first occurrence of `target` with a planted marker. */
export function withPlantedMarker(
  xml: string,
  target: string,
  marker: string,
): string {
  if (!xml.includes(target)) throw new Error("target not found in fixture");
  return xml.replace(target, marker);
}

/** One small fictional invoice; `over` swaps a few fields for a test. */
export function invoiceXml(
  mark: string,
  over: { name?: string; markXml?: string } = {},
): string {
  return `<invoice>
<uid>FICT${mark.slice(0, 20)}</uid><mark>${over.markXml ?? mark}</mark>
<issuer><vatNumber>000000001</vatNumber><country>GR</country><branch>0</branch><name>${over.name ?? "Test Co"}</name></issuer>
<invoiceHeader><series>A</series><aa>1</aa><issueDate>2025-03-14</issueDate><invoiceType>2.1</invoiceType><currency>EUR</currency></invoiceHeader>
<invoiceDetails><lineNumber>1</lineNumber><netValue>100.00</netValue><vatCategory>1</vatCategory><vatAmount>24.00</vatAmount></invoiceDetails>
<invoiceSummary><totalNetValue>100.00</totalNetValue><totalVatAmount>24.00</totalVatAmount><totalWithheldAmount>0.00</totalWithheldAmount><totalFeesAmount>0.00</totalFeesAmount><totalStampDutyAmount>0.00</totalStampDutyAmount><totalOtherTaxesAmount>0.00</totalOtherTaxesAmount><totalDeductionsAmount>0.00</totalDeductionsAmount><totalGrossValue>124.00</totalGrossValue></invoiceSummary>
</invoice>`;
}

/** A `RequestedDoc` page holding the given invoices. */
export function invoicePage(invoices: string[], declaration = ""): Buffer {
  return Buffer.from(
    `${declaration}<RequestedDoc xmlns="${NS}"><invoicesDoc>${invoices.join("")}</invoicesDoc></RequestedDoc>`,
    "utf8",
  );
}
