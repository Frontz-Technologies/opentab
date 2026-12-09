import type { MessageStructureObject } from "imapflow";

/** A real mail has a handful of parts. Anything bigger is hostile or broken. */
export const MAX_STRUCTURE_PARTS = 500;
export const MAX_STRUCTURE_DEPTH = 20;

/**
 * Returns the structure when it is small enough to hand to a caller that walks
 * it, or null. Walks with a stack, so a deep tree cannot overflow the call
 * stack here either.
 */
export function limitStructure(
  root: MessageStructureObject | undefined | null,
): MessageStructureObject | null {
  if (!root) return null;
  let count = 0;
  const stack: { node: MessageStructureObject; depth: number }[] = [
    { node: root, depth: 1 },
  ];
  for (let item = stack.pop(); item; item = stack.pop()) {
    count++;
    if (count > MAX_STRUCTURE_PARTS || item.depth > MAX_STRUCTURE_DEPTH) {
      return null;
    }
    for (const child of item.node.childNodes ?? []) {
      stack.push({ node: child, depth: item.depth + 1 });
    }
  }
  return root;
}
