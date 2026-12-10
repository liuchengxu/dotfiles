Re-sign all commits on a PR branch under the current signing policy and ensure a changelog entry exists.

Input: `$ARGUMENTS` is `<pr-number> [owner/repo]` (e.g., `255`).

## Steps

### 1. Resolve PR metadata explicitly

- Validate and safely quote inputs.
- Use `gh pr view` (with `--repo <owner/repo>` when needed, especially inside worktrees) to fetch `baseRefName`, `headRefName`, `headRepository`, `headRepositoryOwner`, `title`, `body`, `commits`, `headRefOid`, and `url`. Do not infer fork, remote, or base branch names from defaults like `origin/main`.
- Record the verified head repository, head ref, and current remote OID (`headRefOid`).

### 2. Use a canonical worktree

- Reuse an existing compliant worktree already checked out on the PR branch if available.
- Otherwise, fetch the explicit base and head refs and create a worktree under `$PROJECT/.agents/worktrees/<task-name>` per the `Repository worktrees` rule (do not edit the main checkout).
- Run all subsequent Git operations in that worktree.

### 3. Check changelog

- Look for `CHANGELOG.md` in the repo root. If it does not exist, skip this step.
- Search for `#$PR` (e.g., `#255`) in the changelog. If an entry already exists, skip to step 4.
- If no entry exists, read the changelog format and stanza categories, propose a draft based on the PR title/body, and ask the user before editing or committing it.
- Commit any approved changelog addition with plain `git commit` under the current signing policy.

### 4. Re-sign all commits

- Inspect the exact base-to-head commit list (`git log --oneline <base-ref>..HEAD`) and count commits.
- Show the user the exact commit list to be rewritten and ask for confirmation. This command grants neither rewrite nor push authority by itself.
- Re-sign using plain signed Git commands with `GIT_SEQUENCE_EDITOR=true GIT_EDITOR=true` and unchanged signing configuration (no `-c user.signingkey=...`, no `-S`, no `--no-gpg-sign`):
  ```bash
  GIT_SEQUENCE_EDITOR=true GIT_EDITOR=true git rebase --exec 'git commit --amend --no-edit' <base-ref>
  ```
- Verify every rewritten commit in `<base-ref>..HEAD` has a valid signature (`git log --format='%H %G? %GS' <base-ref>..HEAD`) and confirm every commit message was preserved.

### 5. Push

- Ask separately before pushing.
- Push only with `--force-with-lease=<headRefName>:<recorded-oid>` to the explicit verified head repository and `headRefName`; never use plain `--force` or a guessed remote/ref.
- Report the final commits and PR URL.

## Rules

- Never bypass signing controls or modify `commit.gpgsign`, `gpg.ssh.program`, or `user.signingkey`.
- If any step fails with `YUBIKEY_SIGNING_CANCELLED`, abort only a rebase you started (`git rebase --abort`) and stop. Do not retry until the user explicitly asks.
- Never modify commit messages during re-signing (`--no-edit`).
- If the rebase fails (e.g., conflicts or an unexpected rewrite result), stop and report — do not resolve conflicts automatically.
