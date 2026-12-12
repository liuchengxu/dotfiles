# Claude Code rules

- In a background session, a line that starts with `result:` marks the job
  complete. Reserve `result:` for completion. Start long interim replies
  with `status:`.
- Enter the task worktree by path with `EnterWorktree`. Do not let it create another worktree.
