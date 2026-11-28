---
name: code-minimalism
description: >
  Write and review code so each addition earns its cost through required
  behavior, clarity, or structural safety. Use when writing new code,
  reviewing a diff, or running a KISS/necessity pass. Six questions catch
  most problems: what behavior or clarity does this serve, does an existing
  API serve the same rule, can a stable guarantee move earlier, where can
  an error be caught with enough information, what regression does each
  test catch, and does a test prove behavior or only the mechanism.
---

# Code minimalism

## Write-time gate

A review can undo a bad detail cheaply, but a bad first choice — a new API,
propagated state, a test coupled to an unnecessary mechanism — costs turns and
churn to remove, and review's sunk-cost reasoning tends to preserve it. So ask
at the decision points, not as a narrated checklist before every function:

**Write prompt:** What is the simplest change that delivers the required behavior and keeps the normal path, effects, and failures clear?
For a new shared mechanism, what rule does it serve, who owns it, and who depends on it?

- State the required behavior, what must still work, and the smallest intended
  change before the first edit. Name the behavior or clarity an addition buys.
- Search for an existing mechanism before introducing another one. Reuse it
  for the same rule and reason to change; inspect all callers before changing
  shared behavior. Similar code can implement separate policies.
- Establish stable facts once; recheck facts that can change or expire at use.
  Decide where each failure can first be detected with enough information.
- Before writing or keeping a comment, apply the comment policy in
  `references/comment-policy.md` beside this skill: a comment earns its place
  only by that policy's reasons, and its keep-list and exceptions apply
  unchanged. That file is the one authority; do not paraphrase it here.
- Name the distinct behavioral boundaries the tests must prove; do not assume
  the proposed mechanism is necessary for them.

A brief rationale is required only for consequential additions: a new API,
abstraction, state, or validation boundary. Clear names and helpers that expose
the normal path, effects, or failure can earn their lines without an ADR.

For prose, use [writing-docs](../writing-docs/SKILL.md#documentation-and-prose).
The comment policy above remains the authority for code comments.

## Review prompt

What does each meaningful addition earn in behavior, clarity, or safety beyond
the current implementation or coverage? For each new test, name the plausible
regression it catches that the existing suite would miss. Could a simpler
change deliver the same benefit? Which added code, state, API, test, or
comment could it remove or simplify? What concrete savings does it offer, and
what would it cost the reader or caller? Are the normal path, effects, and
errors clear? For a new shared mechanism, are its rule, owner, and dependents
clear?

Review independently: trace a real caller and a failure case. If purpose is
unclear, seek the contract or name the missing evidence; obscurity is not proof
of redundancy. Recommend deletion only with a behavior-preserving alternative
and a concrete gain. Report consequences, not style-only findings.

## The meta-principle

Every line of code has a maintenance cost. Add it for required behavior or
clarity that earns that cost, and prefer mechanisms that make mistakes
structurally impossible when the guarantee can remain true.

Six dimensions, each with one question to ask. The examples are Rust; apply
the same checks with the equivalents of the language at hand.

## 1. Necessity — "What behavior or clarity does this serve?"

Before adding a function, variant, wrapper, test, or constant, name its
required behavior or clarity benefit. An ADR, test, bug report, or external
contract can establish the need; readable names and helpers can expose the
normal path, effects, and failure without a separate decision record.
"It might be useful" is not enough; compatibility needs a real consumer.

Checklist:
- What breaks or becomes harder to understand if I delete it?
- Before deleting an API, path, constant, or test, trace public/external and
  indirect consumers, including old clients or persisted data when relevant.
  The absence of a local construction path does not prove disuse.
- Could a fixed string be a wire contract, or a test catch a plausible
  externally observable regression? Preserve that behavior, not necessarily
  its current implementation.
- Is this kept "just in case," or is a consumer or contract still unverified?
  Name missing evidence rather than treating git history as compatibility.

## 2. Single mechanism — "Does an existing API already guarantee this?"

Before adding a function, method, error variant, or wrapper, check whether
an existing one serves the same rule and should change for the same reason.
Inspect all callers and their contracts before changing shared behavior.
Similar code may implement separate policy, even in the same crate.

Parallel implementations can leave an unsafe old path as a trap for the next
contributor. Audit that path before adding a *new safe path*, but do not merge
policies merely because their current implementations look alike.

Checklist:
- **New sanitization/formatting layer.** Check whether `From` impls,
  `Display`, or constructors already provide the required guarantee. Change
  shared formatting only if all callers need that policy; different audiences
  may need different representations.
- **New wrapper around an inner type.** Can the inner type safely serve its
  callers with a smaller change (e.g., `{0}` → fixed string)? Preserve
  distinctions consumers need for diagnosis or recovery.
- **Duplicated logic between files.** Share a rule with one owner and reason
  to change, not just matching syntax. Weigh coupling and dependencies against
  the duplication removed.

Signals to investigate:
- "This is a *safer* version of X" — can X serve the same contract safely?
- "This keeps the old behavior intact" — is that behavior required or a bug?
- "This way we don't touch existing callers" — which callers need the fix,
  and which legitimately require different behavior?

## 3. Construction-time guarantees — "Can the guarantee move earlier?"

Establish stable facts once, at construction or parsing when possible, rather
than asking each consumer to re-prove them. Recheck facts that can change or
expire at use: authorization, resource availability, or mutable external state
is not guaranteed forever by an earlier check.

Checklist:
- **Sanitization.** Establish a shared representation policy in a constructor,
  `From`, or `Display` when it suits all consumers; keep context-specific
  policies at the appropriate boundary.
- **Validation.** Separate stable input validity from facts that must still
  hold when an effect occurs.
- **Correctness.** Prefer a type that cannot represent the bad state when
  its guarantee remains valid over the value's lifetime.
- **Secondary state.** Derive it where possible. If it must be stored, name
  its owner, writer, and invalidation rule.
- **Constants replicating upstream values.** Cite the upstream source
  in a comment; do not invent a number that "seems right."

## 4. Earliest detection — "What is the earliest point this error can be caught?"

Compile-time errors are better than startup errors, which are better
than test failures, which are better than production incidents. When
choosing where to enforce something, pick the earliest point that has
enough information.

Checklist:
- Can a `const` assert or type-level check replace a runtime check?
- Can a unit test at the leaf replace an integration test at the
  boundary? (Only if the leaf fully proves the property.)
- Does this test assert third-party library internals rather than our
  behavior? Testing that reqwest classifies its own errors is fragile;
  testing that *our* classification handles reqwest's output is robust.
- Do failures retain distinctions callers need to choose an action or recover?
  Do not collapse them merely to shorten code.
- For changes with multiple effects, what can complete before failure, and
  what happens on retry? Choose handling from that contract, not a blanket
  error, logging, or transaction rule.

## 5. Distinct test value — "Does each test prove one distinct thing?"

Name the plausible regression each test catches. Overlapping tests can earn
their cost at different boundaries; remove duplication only when remaining
coverage protects the externally observable behavior.

Checklist:
- Does an existing unit test already cover this classification table?
  The integration test may only need to verify the *wiring* (that the right
  error type flows through), unless boundary behavior adds a distinct risk.
- Is this test merely repeating a construction guarantee, or protecting a
  contract the type system cannot enforce? A fixed string or enum mapping
  may be externally consumed; test it when a plausible change could break it.
- Which wrong implementation would each case catch? Reduce redundant cases,
  not distinct boundaries or externally observable regressions.

## 6. Behavior vs. mechanism — "Does this test prove behavior or require this mechanism?"

A passing test that exercises a mechanism is evidence that the tested
*behavior* matters. It is not evidence that the *mechanism* is the
necessary way to deliver that behavior. Before concluding a mechanism
must stay because a test depends on it, ask whether a
behavior-preserving alternative would satisfy the same test.

This is the most common necessity-analysis failure: a reviewer sees a
test using a cached path, concludes the cache is load-bearing, and
never considers keeping the test while removing the cache.

Checklist:
- Does any test depend on the mechanism, or only on its observable
  result? If the latter, propose the alternative and verify the test
  still passes conceptually.
- Before judging a design necessary or unnecessary, inventory who owns
  each input and what callers independently choose. Identical values across
  known callers suggest a parameter may be unnecessary, but check public,
  indirect, and older consumers before removing the choice.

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
