import type { Decision } from "./reconcile-types";

/** The user has this document already, or a person must look. */
export type ExistingDecision = Extract<Decision, { kind: "link" | "review" }>;

/** A decision that stops a typed save. */
export function isExisting(decision: Decision): decision is ExistingDecision {
  return (
    decision.kind === "review" ||
    (decision.kind === "link" && decision.target.type !== "source")
  );
}
