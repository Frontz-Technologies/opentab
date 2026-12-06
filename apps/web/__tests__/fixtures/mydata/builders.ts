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
