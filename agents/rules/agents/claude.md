# Claude Code rules

- In a background session, a line that starts with `result:` marks the job
  complete. Start a long interim reply with `status:` instead.
- Enter the task worktree by path with `EnterWorktree`. Do not let it create another worktree.
