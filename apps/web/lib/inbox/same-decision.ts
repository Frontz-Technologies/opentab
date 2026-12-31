import type { Decision, Target } from "./reconcile-types";

export const keyOf = (t: Target): string =>
  t.type === "pending" ? `pending:${t.index}` : `${t.type}:${t.id}`;

function assertResolved(targets: Target[]): void {
  if (targets.some((t) => t.type === "pending")) {
    throw new Error("A pending target cannot be compared");
  }
}

/**
 * True when the decision a person saw (expected) still holds (now): same kind;
 * a link names the same target; a review has the same reason and candidates;
 * new always agrees. A pending target in expected throws: resolve it first.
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
