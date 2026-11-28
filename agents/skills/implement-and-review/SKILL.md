---
name: implement-and-review
description: Carry out authorized edits with one worker and a fresh KISS review by a different model, using the trigger in the common rules.
---

# Implement and review

The current harness coordinates both jobs. Use the approved scope, acceptance criteria and task worktree. Follow the [common rules](../../rules/common.md#minimal-safety-rules) for when to use this workflow.

## Choose the pair

Resolve both roles to exact models once, before dispatch: user request > corresponding environment variable > default. Record the pair and reuse it for revisions.

| Role | Environment variable | Default |
|---|---|---|
| Implementer | `IMPLEMENT_AND_REVIEW_IMPLEMENTER` | Sol |
| Reviewer | `IMPLEMENT_AND_REVIEW_REVIEWER` | Astra, then Neon if Astra is unavailable or is the implementer |

Either role accepts an exact provider/model override. Bare Sol resolves to the `model` field in Pi's shared [task-implementer profile](../../pi/agents/task-implementer.md). Resolve other aliases with [ask-models](../ask-models/SKILL.md) and the runner's model list. A native runner may use its own ID only when verified to select the same underlying model.

For the default reviewer only, choose the first available model distinct from the implementer; never replace an explicit user or environment selection. Compare underlying models across provider names, aliases and thinking levels. If a selection is ambiguous, require an exact override before dispatch. Before either dispatch, confirm both resolved models are available, including the default implementer. If either is unavailable, the pair resolves to the same model, or no eligible default reviewer exists, report the blocker. State the resolved pair.

## Run the change

1. **Delegate implementation.** Start one worker in the task worktree. Give it the recorded user edit authorization, assigned files, approved scope and plan if applicable, acceptance checks, applicable trusted global and project constraints, and the [code-minimalism](../code-minimalism/SKILL.md) write-time gate. Identify it as the implementer so it does not launch another workflow. It owns the assigned patch. Name the build/test owner; the coordinator owns both unless explicitly delegated.
2. **Dispatch by capability.** Use the harness's native subagent if it can select the resolved model and working directory. Otherwise launch the approved CLI as a fresh process in the role's assigned directory. For a Pi model, run `pi -p --mode json --no-session --model "$model" "$(cat "$brief")" </dev/null`. Keep the parent's permissions and provider restrictions on either route. Before accepting either role's handoff, check the result and compare the runner-reported provider/model with that role's resolved selection, allowing verified native aliases. Use assistant `message_end` metadata (`.message.provider`, `.message.model`) or equivalent native job-result metadata, not requested flags, the model's own words or a bare session ID. Missing identity remains unverified; a mismatch cannot count as the requested model. Full event logs need not be retained.
3. **Review the patch independently.** Once edits stop, capture the base, diff and new files needed for the change. Follow the snapshot and isolation procedure in [ask-models](../ask-models/SKILL.md). Start a fresh reviewer with that snapshot, the acceptance criteria and the KISS skill. Keep the implementer's rationale out of its first pass. Run the acceptance checks in parallel when they can use separate build outputs.
4. **Give the reviewer these questions.** Does the change meet the acceptance criteria, including failure cases? Which existing callers could this change break? Only if the change touches stored data, what evidence shows compatibility with previous data across migrations and read/write behavior, such as an existing fixture or output from a previous writer exercised by the new reader? Mark compatibility unverified without that evidence. What’s the smaller correct solution and what does it save? Which added code, state, API, test or comment can it remove or simplify while preserving that behavior? Request a location, consequence and specific correction for each finding, plus any gaps. The reviewer reports findings to the coordinator.
5. **Close the review.** Check findings against the source. Send accepted fixes back to the implementer in one batch, rerun affected checks, and have the reviewer confirm material revisions against the updated patch. Hand back the final diff, model pair, verification results and unresolved findings. If a role failed or the reviewed patch is stale, say which work still needs review. Keep exactly one short `work-log.md` per run in its [session folder](../../rules/common.md#session-files), update it for revisions, and link it in the final handoff. Record the exact reviewed commit or patch hash, runner-reported provider/model per role, each finding and decision (explicitly note no findings), checks run with results, and checks still missing. For blocked, stale, failed, unreviewed or unknown-identity runs, record the status, last reviewed revision if any, and missing model or review evidence without implying verification.
