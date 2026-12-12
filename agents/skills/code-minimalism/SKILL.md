---
name: code-minimalism
description: >
  Write and review code so each addition earns its cost through required
  behavior, clarity, or structural safety. Use when writing new code,
  reviewing a diff, or running a KISS/necessity pass.
---

# Code minimalism

## Write-time gate

Use this gate when choosing an API, mechanism, state, or validation boundary.
Do not narrate it before every function.

**Write prompt:** What is the smallest change that delivers the required
behavior and keeps the normal path, effects, and failures clear?

- Before editing, state the required behavior, what must still work, and the
  smallest intended change. Use the checks below to justify additions.
- Briefly justify each new API, abstraction, state, or validation boundary.
  Name the rule, owner, and dependents for shared mechanisms. A clarifying
  name or helper needs no separate rationale.
- Apply the [comment policy](references/comment-policy.md) to comments you
  write or keep. For prose, use [writing-docs](../writing-docs/SKILL.md#documentation-and-prose).
- Name the distinct behaviors and boundaries the tests must prove.
- Before extracting code to remove duplication or lines, count removals
  against new code, caller edits, tests, and manifest overhead. If savings
  are marginal or negative, choose a smaller change or stop and report.

## Handoff gate

If size or diff matters, measure the full patch against the task baseline.
Count tracked changes and task-owned untracked files once. Compare raw and
whitespace-ignored churn, including after review fixes. If the patch misses
the goal, report the tradeoff. Never drop behavior or coverage to hit a count.

## Review prompt

What behavior, clarity, or safety does each addition buy? Would a simpler
change keep that benefit and make the normal path, effects, and errors clear?
What regression does each new test catch that existing checks miss? Name
any shared rule's owner and dependents.

Review independently. Trace a real caller and a failure case. If the purpose
is unclear, find the contract or name the missing evidence. Recommend removal
only with a behavior-preserving alternative and a concrete gain. Report
consequences, not style alone.

## The meta-principle

Each line costs maintenance. Prefer designs that make bad states impossible
when the guarantee holds for the value's lifetime. Apply the six checks in
any language.

## 1. Necessity — "What behavior or clarity does this serve?"

- Look for a requirement, ADR, bug, test, or real consumer. History or a
  hypothetical use is not evidence of compatibility.
- Before deleting an API, path, constant, or test, trace public and indirect
  consumers, including old clients and stored data where relevant. A fixed
  string may be a wire contract even if no local code uses it. Preserve the
  contract, not necessarily its implementation. Name any unknowns.

## 2. Single mechanism — "Does an existing API already guarantee this?"

- Reuse a mechanism for the same rule and reason to change. Inspect all
  callers and their contracts before changing shared behavior. Check whether
  a constructor, `From`, `Display`, or inner type can do the job before
  adding a formatter, wrapper, or error variant. A fixed error string may
  suffice if callers do not need the detail to diagnose or recover.
- Before adding a safer path, audit the old one for callers that need the
  fix. Keep distinct policies separate, such as formats for different
  audiences. Weigh coupling and dependencies against duplication removed.

## 3. Construction-time guarantees — "Can the guarantee move earlier?"

- Establish stable facts at parse or construction time. Enforce shared
  representation rules once and keep context-specific rules at their
  boundary. Recheck changing facts at use, such as authorization or resource
  availability.
- Derive secondary state. If it must be stored, name its owner, writer, and
  invalidation rule. Cite the upstream source in comments for copied constants.

## 4. Earliest detection — "What is the earliest point this error can be caught?"

- Enforce at the first point with enough information. Prefer a type or
  `const` check when it suffices. Use a leaf test only if it proves the full
  property. Test how our code handles reqwest's output, not its internals.
- Keep errors distinct if callers need a different action or recovery.
  For multiple effects, check what can finish before failure and what retry
  does. Pick error handling, logging, or transactions to fit that contract.

## 5. Distinct test value — "Does each test prove one distinct thing?"

- Name the plausible regression each case catches beyond existing coverage
  or type guarantees. Keep cases for distinct boundaries or external
  contracts, such as a stable enum mapping.
- If a unit test covers the classification table, test only the wiring in
  integration unless the boundary adds a distinct risk.

## 6. Behavior vs. mechanism — "Does this test prove behavior or require this mechanism?"

- Check whether the test would still prove the result with a simpler design,
  such as one without the cache. Passing does not prove the mechanism is needed.
- Before dropping a parameter, identify who owns each input and who chooses
  it. Identical values suggest a simplification, but check public, indirect,
  and older callers before removing their choice.

## Worked example

From a retry-classification patch (vault-provers PR #911):

| Removed | Principle violated |
|---|---|
| `sanitized_summary()` method (~50 lines) | Single mechanism + construction-time: `From` impls already sanitized; fixing `HeliosClient` Display was one attribute change |
| `get_json_with_send_retries` (new method) | Single mechanism: extending existing `get_json` restored behavior for all callers |
| `FetchBlockError` variant | Necessity: no construction path produced it after the change |
| Six sub-category diagnostics in summary | Necessity: status code was the only signal needed |
| 10-status × 2-method integration test | Distinct test value: unit test covered the table; integration only needs the wiring |
| Assertions on reqwest's internal error types | Earliest detection boundary: testing library internals is fragile |
