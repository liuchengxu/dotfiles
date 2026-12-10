# Agent configuration

One source for the rules and skills of Antigravity, Codex, Claude Code, and Pi
on every machine. Each machine renders its own instruction files from
these sources. Nothing syncs automatically: preview, apply, then check.

## Layout

| Path | Contents |
|---|---|
| `rules/common.md` | Rules for every agent on every machine. |
| `rules/environment.md` | The machines, their users, and how to reach each one. |
| `rules/machines/<machine>.md` | Rules for one machine. Names the machine. |
| `rules/agents/<agent>.md` | Rules for one agent: `antigravity`, `claude`, `codex`, or `pi`. |
| `rules/render.py` | Renders the rules for this machine. |
| `rules/tests/` | Renderer tests. |
| `skills/<skill>/` | One skill. Only skills in use live here. |
| `claude-hud.json` | Claude status line layout (claude-hud plugin). |
| `git-hooks/` | Global git hooks: forwarding to each repository's own hooks. |

## Where a rule belongs

- **`common.md`** — true for every agent on every machine.
- **`environment.md`** — a fact about a machine, not a rule.
- **Machine file** — names a local path, device, or service on one machine.
- **Agent file** — names one agent's tools, commands, or models.
- **Skill** — a procedure for one kind of task.

Put a shared policy in `common.md` and only its local mechanism in the machine
file. Network addresses stay in `~/.ssh/config`; rules use SSH aliases.

## Generated files

| Agent | Generated file |
|---|---|
| Antigravity | `~/.gemini/config/AGENTS.md` |
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md` |
| Pi | `~/.pi/agent/AGENTS.md` |

Each file is `common.md`, `environment.md`, the machine file, and the agent
file, in that order. The first line records the SHA-256 of the rest of the
file. Do not edit these files: edit the sources and render again. An agent
reads its file when a session starts.

## Render

```bash
python3 ~/.dotfiles/agents/rules/render.py            # preview the diff
python3 ~/.dotfiles/agents/rules/render.py --apply    # back up, then write
python3 ~/.dotfiles/agents/rules/render.py --check    # exit 1 on drift
python3 ~/.dotfiles/agents/rules/tests/test-render.py
```

The renderer renders the sources next to itself, so a worktree's copy renders
that worktree's sources. Preview from a worktree; apply only from `~/.dotfiles`.

It refuses to write a generated file that is a symlink or that changed after
rendering. Fold the edit into the sources, move the file aside, then apply.
A missing file is created.

## Change a rule or skill

1. Edit in a worktree: `~/.dotfiles/.agents/worktrees/<task-name>`.
2. Run the tests, then preview from the worktree:
   `python3 <worktree>/agents/rules/render.py`.
3. Commit in the worktree when the user approves.
4. Fast-forward `~/.dotfiles` to the commit:
   `git -C ~/.dotfiles merge --ff-only <branch>`.
5. Apply and check from `~/.dotfiles`. Skill links point there, so skill
   changes take effect at the same time.
6. Start a new agent session. Running sessions keep the old rules.
7. Push when the user approves. Other machines pull, then apply.

## Skills

One source: each agent's skill directory is a symlink to the whole
`~/.dotfiles/agents/skills` directory, so a skill added to the repo is visible
to Antigravity, Codex, Claude Code, and Pi with no per-skill link step. Run once
per machine after cloning:

```bash
for d in ~/.agents/skills ~/.claude/skills ~/.codex/skills ~/.gemini/config/skills ~/.pi/agent/skills; do
  if [ -e "$d" ] && [ ! -L "$d" ]; then
    if [ -e "$d.pre-single-source" ] || [ -L "$d.pre-single-source" ]; then
      echo "skip $d: $d.pre-single-source already exists"
      continue
    fi
    mv "$d" "$d.pre-single-source" || { echo "skip $d: move failed"; continue; }
  fi
  ln -sfn ~/.dotfiles/agents/skills "$d"
done
```

A real directory is moved aside, never deleted: it may hold skills that were
never linked into the repo. Checking for an existing `.pre-single-source` path
(including a dangling symlink) before calling `mv` prevents `mv` from nesting
`$d` inside an existing backup directory, and a failed move stops that
directory so `ln` never nests a `skills` symlink inside it. Merge anything worth
keeping into the repository directory, then remove the `.pre-single-source`
copy.

An agent-specific skill that must not be shared goes in a subdirectory of that
agent's own config outside these five paths. Pi silently skips a skill whose
frontmatter is not strict YAML; Claude loads it anyway. Quote a `description`
that contains `: `. After adding a skill, confirm that Pi lists it:
`pi -p --no-session "List your skills by name." < /dev/null`.

Skills in use:

| Skill | Needs |
|---|---|
| `adversarial-review` | `gh` for PR reviews. |
| `ask-models` | `pi` with the requested models' providers signed in. |
| `code-minimalism` | — |
| `eli5` | Firefox, to open the page. |
| `grafana-logs` | The Grafana MCP server in each agent (below). |
| `implement-and-review` | — |
| `review-desk` | `gh`, `python3`, `node`. |
| `shed` | Shed desktop app. |
| `slack` | `codex` signed in with its Slack app connected. Also link `scripts/slack` to `~/.local/bin/slack`. |
| `trim-docs` | — |
| `visual-html` | A browser capture tool and image inspection. |
| `vpn` | Clash Verge running. Also link `scripts/vpnctl` to `~/.local/bin/vpnctl`, so it works when Claude is down. |
| `writing-docs` | — |
| `writing-issues-and-prs` | `gh`. |

Grafana MCP server, added once per agent. The first query opens a browser
login; the token stays in `~/.mcp-auth`.

```bash
URL=https://grafana-mcp.tooling.babylonlabs.io/mcp
claude mcp add --scope user grafana -- npx -y mcp-remote "$URL"
codex mcp add grafana -- npx -y mcp-remote "$URL"
# Pi: add to "mcpServers" in ~/.pi/agent/mcp.json:
#   "grafana": {"command": "npx", "args": ["-y", "mcp-remote", "<URL>"]}
```

Atlassian MCP server, for private Confluence pages, in Claude and Pi. Each
asks for an Atlassian login on first use.

```bash
claude mcp add --scope user --transport http atlassian https://mcp.atlassian.com/v1/mcp
# Pi: add to "mcpServers" in ~/.pi/agent/mcp.json:
#   "atlassian": {"url": "https://mcp.atlassian.com/v2/mcp"}
```

## Claude plugins

Plugins install per machine. This table is the list to keep in sync; do not
link `~/.claude/settings.json` into the repository, because Claude writes to it
and it holds machine paths.

| Plugin | Marketplace |
|---|---|
| `claude-hud@claude-hud` | `jarrodwatts/claude-hud` |
| `slack@claude-plugins-official` | built in |
| `codex@openai-codex` | `openai/codex-plugin-cc` |

```bash
claude plugin marketplace add jarrodwatts/claude-hud
claude plugin marketplace add openai/codex-plugin-cc
claude plugin install --scope user claude-hud@claude-hud
claude plugin install --scope user slack@claude-plugins-official
claude plugin install --scope user codex@openai-codex
cp ~/.dotfiles/agents/claude-hud.json ~/.claude/plugins/claude-hud/config.json
```

Claude settings to match on each machine (`~/.claude/settings.json`; Claude
writes to it, so set the keys rather than linking the file):

| Key | Value |
|---|---|
| `permissions.allow` | includes `Bash(*)` |
| `model` | `claude-opus-5-5` |
| `effortLevel` | `xhigh` |
| `tui` | `fullscreen` |
| `env.CLAUDE_CODE_MAX_OUTPUT_TOKENS` | `64000` |
| `env.MAX_THINKING_TOKENS` | `31999` |
| `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` | `500000` |
| `env.CLAUDE_CODE_MAX_CONTEXT_TOKENS` | `872000` |

Then, in Claude, run `/claude-hud:setup` once to set the status line. Slack
asks for a login on first use. When you change the HUD layout, copy
`~/.claude/plugins/claude-hud/config.json` back to `agents/claude-hud.json`.

Codex settings to match (top level of `~/.codex/config.toml`):

```toml
sandbox_mode = "danger-full-access"
approval_policy = "on-request"
```

## Git hooks

`git-hooks/` is the global git hooks directory for every repository on the
machine:

```bash
git config --global core.hooksPath ~/.dotfiles/agents/git-hooks
```

- Each hook name links to `hook`, which runs this directory's checks, then the
  repository's own hook of the same name. A global hooks path would otherwise
  hide the repository's hooks.
- **pre-commit** only forwards to the repository's own hook; there are no
  machine-level checks of our own. Comment hygiene is owned at three
  moments, none of them the commit: at write time (the code-minimalism gate
  applies `skills/code-minimalism/references/comment-policy.md` before
  comments are written), at finish time (the task's touched comments and
  docs are trimmed before handoff, per the common rules), and at review time
  (adversarial-review and model-review prompts check added comments). A
  whole-repository trim is the trim-docs skill, run only when explicitly
  asked. The guarantee is clean-before-review, not clean-before-every-commit.
- `git commit --no-verify` skips the repository's own hook.
- A repository that sets its own `core.hooksPath` does not run these hooks.
  The `pre-commit` framework refuses to install while a global hooks path is
  set: unset it, run `pre-commit install`, then set it again.
- Global ignores (`git config --global core.excludesfile ~/.gitexcludes`, linked
  from `gitexcludes`) must include `.agents/worktrees/` so canonical task
  worktrees under `$PROJECT/.agents/worktrees/` do not dirty the main checkout.

## Pi extensions

`~/.dotfiles/agents/pi/extensions/` holds the Pi extensions in use. Pi loads the whole
directory through the `extensions` array in `~/.pi/agent/settings.json` (machine-local):

```json
"extensions": ["/Users/xlc/.dotfiles/agents/pi/extensions"]
```

New `.ts` files need no link step and load at the next session start or `/reload`.

Pi packages install per machine with `pi install npm:<package>`:

| Package | Note |
|---|---|
| `pi-subagents` | Subagents and the async agents panel. |
| `pi-web-access` | |
| `remote-pi` | |
| `@narumitw/pi-usage` | Quota footer; `footer-model-prefix` styles it. |
| `@guwidoe/pi-prompt-suggester` | |
| `pi-away` | |
| `rpiv-todo` fork | The todo tool; lives in `pi/extensions/rpiv-todo/`, not npm. `todo-gate` and `rename-todos` need it. |

### Idle compaction

The `idle-compaction.ts` extension is opt-in. After loading it, run
`/idle-compact on`; use `/idle-compact off` to stop future attempts and
`/idle-compact status` to inspect the setting. The preference is saved in
`~/.pi/agent/idle-compaction.json` (or the configured Pi agent directory).

It invokes Pi's normal compaction after 45 minutes without terminal input or
agent work, when estimated context is at least 200,000 tokens. It runs only
in interactive mode, requires Pi auto-compaction to be enabled, and skips an
active main-agent run, queued messages, or a nonempty editor. It does not
track independent shell processes or remote agents. Session/model changes
invalidate the timer. Reload/resume starts a fresh 45-minute wait.

A persisted attempt receipt prevents retries on unchanged conversation,
including after failures or reloads. New conversation allows a new attempt.
Compaction uses Pi's configured summary model and recent-message retention,
keeps the original transcript, and pins a where-we-are digest above the
editor (goal, current work, blockers, next step, parsed from the compaction
summary) until your next action. It costs tokens and can lose detail from
the working context. This is not a cache-expiry scheduler and does not
guarantee provider prompt-cache savings. Turning it off can cancel an
attempt before summarization starts. Once summarization is underway, use
Pi's normal cancellation control to stop it.

## Local files

These stay on each machine and out of the repository:

| Path | Contents |
|---|---|
| `~/.local/state/agent-rules/machine` | This machine's name, for example `studio`. |
| `~/.local/state/agent-rules/backups/` | Generated files as they were before each apply. |
| `~/.ssh/config` | Address, user, key, and pinned host key for each alias. |

## Local YubiKey signing setup

Run by the operator (never by an agent without explicit provisioning approval)
from a local Terminal window on a Mac with the YubiKey plugged in:

```bash
~/.dotfiles/agents/claude/scripts/yubikey-local-setup
~/.local/bin/yubikey-pin-store
```

`yubikey-local-setup` downloads the key handle, points `~/.gitconfig-babylonlabs`
at `~/.local/bin/yubikey-sign`, and verifies one signature. `yubikey-pin-store`
stores the PIN in the login keychain so later signatures need only a Sign click
and a tap.

## Add a machine

1. Add a row to `rules/environment.md`.
2. Add `rules/machines/<machine>.md` with the line ``This machine is `<machine>`.``
3. On each peer, add a `Host <alias>` entry to `~/.ssh/config` with a pinned
   host key.
4. On the new machine, write its name to the machine file. Move any existing
   generated files aside, then apply.

## Move MacBook off the old setup

The old setup on MacBook (checked 2026-10-31):

| Path | Old setup |
|---|---|
| `~/.claude/CLAUDE.md` | Symlink to `~/.dotfiles/claude/CLAUDE.md`, which `@`-imports `~/.dotfiles/ai-rules/*.md`. |
| `~/.codex/AGENTS.md` | File generated by `~/.dotfiles/codex/build-agents.sh`. |
| `~/.pi/agent/AGENTS.md` | Symlink to `~/.dotfiles/pi/AGENTS.md`. |
| `~/.pi/agent/extensions/shared-working-rules.ts` | Symlink to `~/.dotfiles/pi/extensions/`. Loads `ai-rules/` into every Pi run. |

The repository no longer has any of these sources, so step 1 breaks these
links; steps 3 and 4 replace them.
| `~/.claude/skills`, `~/.agents/skills`, `~/.pi/agent/skills` | Each a symlink to the whole `~/.dotfiles/agents/skills`. |

Steps, each with the user's approval:

1. Bring `~/.dotfiles` up to date with `origin/master`. Check first for local
   changes; preserve any that are not in `origin/master`. The pull moves or
   deletes `claude/`, `codex/`, `pi/`, and `ai-rules/`, which about 30 links
   point into, including signing: `gpg.ssh.program` is
   `~/.local/bin/yubikey-sign`, and `yubikey-sign-server` serves Studio's
   remote signing. Before the pull, list them:
   `find ~ -maxdepth 4 -type l -lname '*/.dotfiles/*'`. Right after it, point
   each signing link at `agents/claude/scripts/`, confirm a signed commit on
   MacBook and on Studio, then handle the other links in the steps below.
2. Write `macbook` to `~/.local/state/agent-rules/machine`.
3. Move the three rule files aside to
   `~/.local/state/agent-rules/backups/pre-migration-<UTC time>/`, then apply
   and check.
4. Move `shared-working-rules.ts` aside, or Pi loads the old rules as well.
5. Replace the five skill directories with links to the whole repository skills
   directory (see Skills). Move any real directory aside first; its skills are
   worth merging into the repository directory before the copy is removed.
6. Add the Grafana MCP server to Codex. Claude and Pi already have it.
7. Make the Claude plugins match the table in Claude plugins. MacBook also has
   `code-review`, `frontend-design`, `superpowers`, `warp`, and disabled
   `rust-analyzer-lsp`, `andrej-karpathy-skills`, `baby-skills`; ask the user
   before uninstalling any of them.
8. Replace the old global hooks: `core.hooksPath` points to
   `~/.claude/git-hooks` (comment-cleanup and diff-audit gates). Set it to
   `~/.dotfiles/agents/git-hooks` (see Git hooks).
9. Replace the Pi extension links (see Pi extensions); move unlinked old
   files aside. MacBook also has the `pi-gmail` and `pi-webserver` packages
   and lacks `pi-away`; ask the user before changing them.
10. Start a new session of each agent and confirm that it loads the new rules,
    skills, plugins, hooks, and extensions.

After both machines work, remove `~/.config/agent-rules/` from Studio.
