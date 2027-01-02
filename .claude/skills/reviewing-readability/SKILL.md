---
name: reviewing-readability
description: Reviews comments, JSDoc and names in changed code for a reader new to the codebase and returns findings with concrete rewrites. It does not edit code. Use when reviewing a change or pull request, when asked to check readability, comments or naming, or from the reviewing-changes agent.
---

# Reviewing readability

Evaluate comments, JSDoc and names (functions, components, hooks, variables, types, test titles) in the given scope. The default scope is the branch's changed lines. Report only; the caller decides what to apply.

## Reader

A TypeScript and React developer who knows the stack but not this codebase or the history of the change. They read the code where it is, without the PR or issue open.

## Principles

1. Explain why, or what breaks without it. Don't restate the code.
2. The first sentence states the rule or intent. Edge cases come after.
3. Shorter wins: a comment or JSDoc fits in two lines. Lint refuses more; only a law, race, security, tenancy or database trap may take more, with the exception in `docs/CONVENTIONS.md#comment-hygiene`.
4. Several cases read better as a short list after a one-line summary.
5. Define or replace project jargon ("org context", "deep module") unless it is defined nearby.
6. Names stand alone: a function, hook, component or test title says what it does without reading the body. Test titles describe behaviour ("rejects an invoice without line items"), not internals.
7. Comment non-obvious logic, never the obvious. Flag complex logic, workarounds and magic numbers with no comment, and exported functions whose purpose isn't clear from name and signature with no JSDoc.
8. Describe the code as it is now, not the story of the change: no "added to fix", "previously", "now we", "see PR #nnn". History belongs in the commit message.
9. Keep an issue or PR reference only when the code is hard to follow without it and the reader can reach it (a public issue). A reference that only records where the change came from is history: drop it.
10. "No-op", "unreachable" and "fallback" comments say why.
11. Use active voice and name the actor ("the worker retries the job", not "the job is retried").

## Process

Collect the items in scope. For each, ask: does a newcomer get it on first read? Can it be shorter? Does it explain why? Does the first sentence lead? Then scan for missing comments on non-obvious logic.

## How much to flag

Rewording is cheap, so flag every change that makes the code clearer or shorter. Skip only lateral, taste-only rewrites. No severity levels. When one problem repeats in a file (for example several history comments), report it once with all its locations.

## Output

Group by file. For each finding: the location (file:line or symbol), the problem in one line, and the exact proposed text (the rewritten comment, the new name, or the comment to add). End with a one-line count of findings per file.

## Leave alone

Type annotations; comments that mark a subtle correctness constraint (ordering, races, security); references a reader needs and can reach; license headers; generated files and `apps/web/components/ui/` (shadcn).

Adapted from the Streamlit project's reviewing-readability skill (Apache-2.0).
