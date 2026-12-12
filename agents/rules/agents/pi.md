# Pi rules

- Every operation the agent starts is visible to the user. Label each call:
  - Bash: pass `description`. Without it, the call is blocked.
  - Codemode: start the script with a `//` comment naming the operation.
- When pending jobs leave no useful authorized work, end the turn. Do not
  call tools, poll, sleep, run no-ops, or repeat status. If a final reply is
  needed, say "Waiting for <job>." once. A completion notice or user message
  resumes the run. When any background job completes, inspect its output and
  continue authorized dependent work.
- Handle new user messages in the same turn. Keep working unless the message
  changes, pauses, or cancels the work, or only background jobs remain.
- Run independent work in parallel:
  - Put independent tool calls in one turn. Pi runs them together.
  - For commands taking more than a few seconds, set `run_in_background: true`.
  - When tool or project policy allows delegation, fan out independent work
    with `subagent` (`{workflow: "parallel", ...}` or `runs.all` in a script).
  - List parallel work in the one `in_progress` task's description.
- Run dependent steps in order. Also use a sequence when steps share files,
  a worktree, or a build directory. Verify each result before relying on it.
- Launch subagents as named agents (for example `worker`, `reviewer`, `oracle`) with an explicit model and thinking level, so the async panel shows what each one does. Brief each one with the goal, what is already ruled out, the files to read, and its scope. Check its claims before you rely on them, and never report a result that has not arrived.
- For multi-step work, update the task list at each event, not from memory at the end:
  - Mark exactly one task `in_progress` before you start it.
  - Mark it `completed` immediately after its verification passes. A process exit alone does not verify work.
  - When work fails or is blocked, keep its task `in_progress` and record the blocker in its description.
  - When the scope changes, update task subjects, descriptions, and dependencies immediately.
  - Before every final response, reconcile the list with actual progress. The todo gate audits this when the run settles and asks once for a correction.
