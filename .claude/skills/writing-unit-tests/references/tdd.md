# Test-driven development

## The loop

- Red before green: write a failing test, run it, see it fail for the right reason, then write only enough code to pass it.
- One vertical slice at a time: one test, one implementation, repeat. Each test responds to what the last cycle taught you.
- Refactor outside the loop, with the tests green, not in the middle of a cycle.

## Agree the seams first

A seam is the public boundary you test at, for example a server action or a lib module's `index.ts` export. Before writing tests, list the seams and agree them (in the plan or the issue). Don't test internals or private helpers.

## What a good test is

It checks behaviour through the public interface, reads like a specification and survives refactors. Mock only at system boundaries (network, Redis, S3, time), never your own modules.

## Anti-patterns

- Implementation-coupled tests: they mock internal collaborators or assert call counts. The tell is a test that breaks on a refactor with no behaviour change.
- Tautological tests: the expected value is recomputed the way the code computes it, so the test passes by construction. Use an independent literal or a worked example.
- Writing all tests first: the tests describe imagined behaviour and lock in structure before you understand the code. Work in slices instead.

## How this repo applies it

- Characterisation tests before a refactor: add tests that pass on the old code first, then refactor with them green.
- Failing-first evidence: quote the failing output, or name the tests you saw fail, in the PR description.
- Rollback tests: inject the failure with a Postgres trigger in the PGlite test database instead of mocking the db. See "Simulating a failed write" in `SKILL.md`.
- Writes: checking the stored result is part of the behaviour, not a side channel. Read the row back from the db and assert on it, because an action can return success and still have written nothing, or the wrong thing.

Adapted from Matt Pocock's tdd skill (MIT).
