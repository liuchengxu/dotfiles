---
name: implement-and-review
description: Carry out an authorized implementation with one worker and a fresh KISS review by a different model. Use when the user asks to implement an agreed plan or requests this workflow for a change.
---

# Implement and review

The current harness coordinates both jobs. Use the approved scope, acceptance criteria and task worktree. For a routine edit, use the direct path unless the user requests independent review.

## Choose the pair

Resolve both roles before editing. A model named in the request takes priority over the corresponding environment variable.

| Role | Environment variable | Default |
|---|---|---|
| Implementer | `IMPLEMENT_AND_REVIEW_IMPLEMENTER` | Sol |
| Reviewer | `IMPLEMENT_AND_REVIEW_REVIEWER` | Astra, then Neon if Astra is unavailable or is the implementer |

For example, “Implement the plan with GLM and use Neon for the KISS review” overrides both roles. Either role accepts an exact provider/model ID. Resolve aliases with [ask-models](../ask-models/SKILL.md) and the runner's model list. For Sol or Neon on Pi, check `pi --list-models` for the configured provider and current version.

Choose the first available default reviewer distinct from the implementer. Compare underlying models across provider names, aliases and thinking levels. If the configured pair resolves to the same model, a requested model is unavailable, or no eligible default reviewer exists, report the blocker before dispatch. State the resolved pair.

## Run the change

1. **Delegate implementation.** Start one worker in the task worktree. Give it the plan, acceptance checks, trusted project instructions and the [code-minimalism](../code-minimalism/SKILL.md) write-time gate. Identify it as the implementer so it does not launch another workflow. It owns the patch. The coordinator owns the build and tests unless explicitly delegated.
2. **Dispatch by capability.** Use the harness's native subagent if it can select the resolved model and working directory. Otherwise launch the approved CLI as a fresh process in the role's assigned directory. For a Pi model, run `pi -p --no-session --model "$model" "$(cat "$brief")" </dev/null`. Keep the parent's permissions and provider restrictions on either route. Check the actual model used and the result before accepting the handoff.
3. **Review the patch independently.** Once edits stop, capture the base, diff and new files needed for the change. Follow the snapshot and isolation procedure in [ask-models](../ask-models/SKILL.md). Start a fresh reviewer with that snapshot, the acceptance criteria and the KISS skill. Keep the implementer's rationale out of its first pass. Run the acceptance checks in parallel when they can use separate build outputs.
4. **Give the reviewer two questions.** Does the change meet the acceptance criteria, including failure cases? Which added code, state, API, test or comment can be removed or simplified while preserving that behavior? Request a location, consequence and specific correction for each finding, plus any gaps. The reviewer reports findings to the coordinator.
5. **Close the review.** Check findings against the source. Send accepted fixes back to the implementer in one batch, rerun affected checks, and have the reviewer confirm material revisions against the updated patch. Hand back the final diff, model pair, verification results and unresolved findings. If a role failed or the reviewed patch is stale, say which work still needs review.
