import type { MessageStructureObject } from "imapflow";
import {
  MAX_ENCODED_BYTES,
  MAX_PARTS_PER_MESSAGE,
  MAX_PICK_DEPTH,
  MAX_PICK_NODES,
  MIN_IMAGE_BYTES,
} from "./limits";
import { cleanName } from "./sniff";

export type SkipReason =
  | "nested_mail"
  | "inline_image"
  | "too_small"
  | "too_large"
  | "too_many"
  | "bad_type"
  | "too_complex";

export interface AttachmentPart {
  partId: string;
  name: string;
  encodedSize: number;
  declaredType: string;
}

export interface PickResult {
  parts: AttachmentPart[];
  skipped: { reason: SkipReason; name: string }[];
}

// Some mailers send other names for the same types. Only the bytes decide.
const IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png"]);
const PDF_TYPES = new Set(["application/pdf", "application/x-pdf"]);

function nameOf(node: MessageStructureObject): string {
  const raw = node.dispositionParameters?.filename ?? node.parameters?.name;
  return cleanName(raw, 100);
}

function sizeOf(node: MessageStructureObject): number {
  return Number.isFinite(node.size) ? Number(node.size) : 0;
}

function isNamed(type: string, name: string, ext: RegExp): boolean {
  return type === "application/octet-stream" && ext.test(name);
}

/** Decides what to do with one non-multipart node. Pure. */
function judgeLeaf(
  node: MessageStructureObject,
  type: string,
  parent: string,
  keptSoFar: number,
): "keep" | "ignore" | SkipReason {
  const name = nameOf(node);
  if (type === "message/rfc822") return "nested_mail";
  const isImage =
    IMAGE_TYPES.has(type) || isNamed(type, name, /\.(jpe?g|png)$/i);
  if (!(PDF_TYPES.has(type) || isImage || isNamed(type, name, /\.pdf$/i))) {
    // Bodies and signatures are not attachments; a named file is.
    return name && !type.startsWith("text/") ? "bad_type" : "ignore";
  }
  const size = sizeOf(node);
  if (!node.part) return "bad_type";
  if (size > MAX_ENCODED_BYTES) return "too_large";
  if (isImage && parent === "multipart/related") return "inline_image";
  if (isImage && size < MIN_IMAGE_BYTES) return "too_small";
  return keptSoFar >= MAX_PARTS_PER_MESSAGE ? "too_many" : "keep";
}

/**
 * Picks the parts worth downloading from a body structure. Pure: it reads
 * declared types and sizes only, and none of them is trusted later (the bytes
 * are checked after download). Walks multipart nodes with a stack, so a deep
 * tree cannot overflow the call stack, and never opens `message/rfc822`.
 * Inline disposition and Content-ID are no signal: phones send real photos
 * and PDFs that way. Only a picture inside `multipart/related` is page decor.
 */
export function pickAttachmentParts(
  root: MessageStructureObject | null | undefined,
): PickResult {
  const result: PickResult = { parts: [], skipped: [] };
  if (!root) return result;
  // imapflow gives no part id to a mail that is one single part: it is "1".
  const start = root.part || root.childNodes ? root : { ...root, part: "1" };
  const skip = (reason: SkipReason, name: string) =>
    result.skipped.push({ reason, name });

  type Item = { node: MessageStructureObject; parent: string; depth: number };
  const stack: Item[] = [{ node: start, parent: "", depth: 1 }];
  let seen = 0;
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { node, parent, depth } = item;
    if (++seen > MAX_PICK_NODES) {
      skip("too_complex", "");
      break;
    }
    const type = String(node.type ?? "").toLowerCase();
    if (type.startsWith("multipart/")) {
      if (depth >= MAX_PICK_DEPTH) {
        skip("too_complex", "");
        continue;
      }
      const kids = node.childNodes ?? [];
      // Reversed, so parts come off the stack in document order.
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push({ node: kids[i], parent: type, depth: depth + 1 });
      }
      continue;
    }
    const verdict = judgeLeaf(node, type, parent, result.parts.length);
    if (verdict === "ignore") continue;
    if (verdict === "keep") {
      result.parts.push({
        partId: node.part as string,
        name: nameOf(node),
        encodedSize: sizeOf(node),
        declaredType: type,
      });
    } else {
      skip(verdict, nameOf(node));
    }
  }
  return result;
}
