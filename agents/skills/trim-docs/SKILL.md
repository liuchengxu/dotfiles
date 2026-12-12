---
name: trim-docs
description: >
  Tighten existing documentation and comments by removing redundancy, repetition,
  and narration while preserving contracts and meaning. Use when asked to trim,
  tighten, or clean up docs, comments, or a repository's prose — "trim this
  repo", "tighten the docs before the PR". Not for writing new docs (use
  writing-docs) or gating new code (use code-minimalism).
---

# Trim docs

Trim prose without refactoring code or cleaning up unrelated text.

## Scope

- Name the files, directory, or diff range before editing. Trim the whole
  repository only on explicit request.
- Name the reader the text serves (caller, operator, reviewer) and trim toward
  that reader.
- Generated, vendored, and third-party files are out of scope. License headers,
  lint and tool directives stay untouched.

## What may go

- Comments judged against `~/.dotfiles/agents/skills/code-minimalism/references/comment-policy.md`
  — its reasons, its flag list, and its keep list apply unchanged.
- Repeated explanations. Keep the authoritative one and link to it.
- Narrated history, session and PR references, and steps that restate the
  code's own structure.
- Prose that a section heading or an identifier already says.

## What must stay

- Contracts, preconditions, and normative force ("must", "only", "never") —
  compress the wording if needed, never the obligation.
- Warnings whose loss would mislead an operator, examples a reader needs to use
  the thing, provenance that licensing or attribution requires.
- Repetition that serves independently read sections: a README summary and a
  reference section may both state a fact if each is read alone.

## Rules

- Read the surrounding code and authoritative doc. Apply the deletion, mirror,
  and final-state tests in [writing-docs](../writing-docs/SKILL.md#documentation-and-prose)
  before cutting. Apparent redundancy may be the reader's only source.
- Uncertainty means retain and report, never delete.
- No deletion quotas and no drive-by rewrites of what stays: the smallest diff
  that removes the excess.
- Verify before claiming done: the before/after meaning of every trimmed
  passage, references to removed anchors or sections, and any doc build or
  doctest the scope has. State what you did not check.
