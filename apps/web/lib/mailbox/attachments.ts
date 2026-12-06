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

const IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

function nameOf(node: MessageStructureObject): string {
  const raw = node.dispositionParameters?.filename ?? node.parameters?.name;
  return cleanName(raw, 100);
}

function isPdfByName(node: MessageStructureObject, name: string): boolean {
  return node.type === "application/octet-stream" && /\.pdf$/i.test(name);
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
  const skip = (reason: SkipReason, name: string) =>
    result.skipped.push({ reason, name });

  type Item = { node: MessageStructureObject; parent: string; depth: number };
  const stack: Item[] = [{ node: root, parent: "", depth: 1 }];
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
    const name = nameOf(node);
    if (type === "message/rfc822") {
      skip("nested_mail", name);
      continue;
    }
    const isImage = IMAGE_TYPES.has(type);
    if (!(type === "application/pdf" || isImage || isPdfByName(node, name))) {
      // Bodies and signatures are not attachments; a named file is.
      if (name && !type.startsWith("text/")) skip("bad_type", name);
      continue;
    }
    const size = Number.isFinite(node.size) ? Number(node.size) : 0;
    if (!node.part) {
      skip("bad_type", name);
    } else if (size > MAX_ENCODED_BYTES) {
      skip("too_large", name);
    } else if (isImage && parent === "multipart/related") {
      skip("inline_image", name);
    } else if (isImage && size < MIN_IMAGE_BYTES) {
      skip("too_small", name);
    } else if (result.parts.length >= MAX_PARTS_PER_MESSAGE) {
      skip("too_many", name);
    } else {
      result.parts.push({
        partId: node.part,
        name,
        encodedSize: size,
        declaredType: type,
      });
    }
  }
  return result;
}
