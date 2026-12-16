import { SaxesParser } from "saxes";
import { MydataInboundError } from "./errors";

/** Limits for one myDATA response. Tune after a real sandbox page. */
export const XML_LIMITS = {
  maxBytes: 16 * 1024 * 1024,
  maxDepth: 12,
  // A full 16 MiB page of small invoices holds roughly 450,000 to 600,000
  // elements, so the byte cap decides for real data. Only floods of tiny
  // elements reach this cap (about 230 MB of tree at the limit).
  maxElements: 1_000_000,
  /** One text value is cut here, not rejected. */
  maxTextLength: 4096,
} as const;

export interface XmlNode {
  /** Resolved namespace URI, empty for no namespace. Never a prefix. */
  ns: string;
  name: string;
  /** Exact text (not trimmed, so tokens stay unchanged); empty for elements with children. */
  text: string;
  children: XmlNode[];
}

const CHUNK_CHARS = 64 * 1024;

/** A cut can end between the two halves of a surrogate pair; drop the half. */
function dropLoneSurrogate(value: string): string {
  const last = value.charCodeAt(value.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? value.slice(0, -1) : value;
}

function decodeUtf8(body: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new MydataInboundError("unsupported_encoding");
  }
}

/**
 * Builds a small element tree from a UTF-8 XML body, or throws a
 * `MydataInboundError`. Strict: no DOCTYPE, no processing instructions, no
 * entities beyond the five predefined ones, bounded depth, element count and
 * text length. Errors never carry parser messages or any part of the body.
 */
export function parseXmlTree(body: Buffer): XmlNode {
  if (body.length > XML_LIMITS.maxBytes) {
    throw new MydataInboundError("too_large");
  }
  const text = decodeUtf8(body);

  const parser = new SaxesParser({ xmlns: true });
  const stack: XmlNode[] = [];
  // The cast keeps TypeScript from narrowing this to `null` across the callbacks.
  let root = null as XmlNode | null;
  let elements = 0;

  parser.on("doctype", () => {
    throw new MydataInboundError("unsafe_xml");
  });
  parser.on("processinginstruction", () => {
    throw new MydataInboundError("unsafe_xml");
  });
  parser.on("xmldecl", (decl) => {
    // XML 1.1 allows control characters through character references.
    if (decl.version && decl.version !== "1.0") {
      throw new MydataInboundError("unsafe_xml");
    }
    if (decl.encoding && !/^utf-8$/i.test(decl.encoding)) {
      throw new MydataInboundError("unsupported_encoding");
    }
  });
  parser.on("opentag", (tag) => {
    elements++;
    if (elements > XML_LIMITS.maxElements) {
      throw new MydataInboundError("unsafe_xml");
    }
    if (stack.length >= XML_LIMITS.maxDepth) {
      throw new MydataInboundError("unsafe_xml");
    }
    const node: XmlNode = {
      ns: tag.uri,
      name: tag.local,
      text: "",
      children: [],
    };
    const parent = stack[stack.length - 1];
    // Text before a child is only layout (indentation), so drop it.
    if (parent) parent.text = "";
    if (parent) parent.children.push(node);
    else root = node;
    stack.push(node);
  });
  const onText = (chunk: string) => {
    const current = stack[stack.length - 1];
    // Only leaf text is kept; text between and after children is layout.
    if (!current || current.children.length > 0) return;
    // Memory guard: past the cap the rest of this one value is dropped. The
    // value then fails its own validation (a MARK, date or amount) and only
    // its document is set aside; a name is simply stored cut.
    const room = XML_LIMITS.maxTextLength - current.text.length;
    if (room > 0) current.text += chunk.slice(0, room);
  };
  parser.on("text", onText);
  parser.on("cdata", onText);
  parser.on("closetag", () => {
    const node = stack.pop();
    if (!node) return;
    node.text = node.children.length > 0 ? "" : dropLoneSurrogate(node.text);
  });

  try {
    for (let i = 0; i < text.length; i += CHUNK_CHARS) {
      parser.write(text.slice(i, i + CHUNK_CHARS));
    }
    parser.close();
  } catch (err) {
    if (err instanceof MydataInboundError) throw err;
    // saxes reports well-formedness problems as plain Error objects. Only the
    // kind is used; the message can echo document content and is dropped.
    const message = err instanceof Error ? err.message : "";
    throw new MydataInboundError(
      /undefined entity/i.test(message) ? "unsafe_xml" : "not_xml",
    );
  }

  if (!root) throw new MydataInboundError("not_xml");
  return root;
}
