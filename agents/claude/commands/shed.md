Open a Markdown file or a folder in Shed's Preview, or a worktree's changes in Shed's Changes. A running Shed takes the request and comes to the front; when none runs, the call starts one.

- **Preview**: `$ARGUMENTS` is a Markdown file or a folder.
- **Changes**: `$ARGUMENTS` starts with `--diff`, then a worktree or repository folder (the current folder when none is given). The base is the remote's default branch (`origin/HEAD`), else `origin/main`, `origin/master`, `main` or `master`. Add `--base <ref>` to choose another. The review includes uncommitted work; add `--scope committed` or `--scope uncommitted` to change that.

Shed is a GUI app, so run the command with the Bash sandbox disabled, passing each user argument as a literal, safely quoted argument (never interpret it as shell code):

```bash
python3 ~/.dotfiles/agents/claude/scripts/shed-open.py <arguments>
```

If it succeeds, confirm in one line what opened. If it fails, show its message. For an HTML or PDF file, use `/lore`: Shed previews only Markdown.
