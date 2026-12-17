import type { Decision, Target } from "./reconcile-types";

export const keyOf = (t: Target): string =>
  t.type === "pending" ? `pending:${t.index}` : `${t.type}:${t.id}`;

function assertResolved(targets: Target[]): void {
  if (targets.some((t) => t.type === "pending")) {
    throw new Error("A pending target cannot be compared");
  }
}

/**
 * Whether the decision a person saw (`expected`) still holds (`now`). Same
 * kind; a link names the same target (`via` is ignored); `new` always agrees
 * (a suggestion is ignored); a review has the same reason and the same set of
 * candidates (`differences` are ignored). A `pending` target in `expected`
 * throws: the caller must turn it into the stored document first.
 */
export function sameDecision(expected: Decision, now: Decision): boolean {
  if (expected.kind === "link") assertResolved([expected.target]);
  if (expected.kind === "review") assertResolved(expected.candidates);
  if (expected.kind === "new") return now.kind === "new";
  if (expected.kind === "link") {
    return now.kind === "link" && keyOf(expected.target) === keyOf(now.target);
  }
  if (now.kind !== "review" || now.reason !== expected.reason) return false;
  const a = new Set(expected.candidates.map(keyOf));
  const b = new Set(now.candidates.map(keyOf));
  return a.size === b.size && [...a].every((k) => b.has(k));
}
