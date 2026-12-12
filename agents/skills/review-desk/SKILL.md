---
name: review-desk
description: >
  Build and operate an offline review desk for GitHub PR review threads or
  audit-finding issues: the agent fetches, analyses and drafts, the page
  renders, the human edits, checks and approves, and the approved set is posted
  only when the human asks. Use when asked to "prepare the review replies",
  "work through the PR comments", "close the audit findings", or to render such
  a desk again after comments change.
---

# Review desk

A desk is local files and one HTML page, with no daemon or dedicated CLI.
See [README.md](README.md) for design and tests.

```
desk/
  raw/meta.json      target inputs and thread tip pins
  raw/*.json         fetched items, as gh returns them
  raw/replies.json   thread analysis   (prompts/thread-reply.md)
  raw/checks.json    finding analysis  (prompts/finding-verdict.md)
  data.js | data-findings.js   built from raw/
  option-1-inbox.html | findings.html   the page, copied unchanged
  state.json         the human's work, moved by Export/Import in the page only
```

Keep `raw/` as the source snapshot. Rebuild data from it without overwriting
`state.json`. Keep that file to recover the exported review through Import.

## Steps

1. **Resolve and print the target.** Confirm repo, kind (`thread` or
   `finding`), and PR number(s) or milestone. Ask before fetching if ambiguous.
   Write the target to `raw/meta.json` first. Never guess pins.
2. **Fetch and pin.** Use [Start a run](#start-a-run). Before analysis, record
   and print reviewed commits and live heads for all thread PRs, and candidate
   heads from verified `raw/prs.json` results for findings. Reconcile with
   GitHub. Raise caps (including 200) or paginate. Report unreachable items
   and remaining gaps.
3. **Analyse at the pins.** Read each request and the relevant code.
   - Threads: use `prompts/thread-reply.md` to draft `raw/replies.json`.
   - Findings: use `adversarial-review`'s “Findings filed by others”, then
     `prompts/finding-verdict.md` for the fix, in `raw/checks.json`.
4. **Build and open.** Use `build.py` for threads or `build-findings.py` for findings.
5. **Review.** The human edits bodies, sets dispositions or verdicts, checks
   the evidence, and approves through [the gate](#the-gate). For dispositions
   or groups spanning threads, record one internal `conversation` item with
   the overall disposition and groups, and an ID distinct from thread roots.
   Keep it out of `raw/replies.json` and publication. It grants no approval.
6. **Move state.** Use *Export state* and *Import state*. On GitHub changes,
   export the old state and fetch into a new run. Before importing, match
   repo, desk identity, pins, and candidates to the new run. Reject missing
   metadata or an older revision manually. Thread import can accept missing
   `repo`, and findings import can accept missing `heads`. Never bypass a
   rejected import or treat a successful import as approval.
7. **Publish only when asked and after [the gate](#the-gate).** Post one
   approved item at a time, never notes, conversation summaries, or
   `no-reply` rationales. Use `--repo owner/name` with `gh issue` and
   `repos/owner/name/...` with `gh api`. Follow
   [Review replies](../writing-issues-and-prs/SKILL.md#review-replies) for threads.
   Verify each result and append item ID, body digest, posted URL or ID, and
   timestamp to `receipts.jsonl` in the run folder. Report the outcome. Check
   GitHub for the comment before retrying an uncertain post.

## Check status

The analysis cannot set a status: the page starts every check unchecked.

| Stored | Page label | Passes the gate |
|---|---|---|
| `verified` | Checked | yes |
| `open` | Unverified | no |
| `wrong` | Contradicted | no |
| anything else | — | no |

## Finding verdicts

| Verdict | Closes the issue | Meaning |
|---|---|---|
| `fixed` | yes | the defect cannot occur at a non-draft candidate's head |
| `partial` | no | narrowed, still reachable |
| `not-fixed` | no | the change does not address the cause |
| `deferred` | yes | not fixed here; the comment names the issue that keeps tracking it |
| `not-applicable` | yes | the finding misreads the code |

Closing a `deferred` issue does not resolve the finding; the tracking issue
keeps it open.

## The gate

Approve only from *drafted*, never in advance. Require:

- Every check `verified` by the human. A finding without checks is *not analysed*.
- A closing verdict and written comment for a finding, or a non-empty,
  non-duplicate reply for a thread. `fixed` needs a non-draft candidate.
- Current pins. A draft from before a head moved is stale.

The page compares `{body, evidence, pin}` to detect drift. This is not a
signature or proof of who approved. Body text is trimmed and the findings
verdict is included. The evidence digest covers check IDs and statuses, not
evidence text. A thread can stay *Ready* after its evidence text changes.

Before reusing approval or posting, manually match the exact body, evidence
text, and source snapshot to what the human approved. Verify the destination
and live pins. Check replies and resolution for threads, and issue state,
discussion, candidate heads, and draft status for findings. Reject missing
metadata. On drift, stop that item, re-read the source, and get fresh approval.

## Limits

The page knows only its input snapshot. It has no credentials and generates
no posting command. Use one writer at a time. A crash loses edits made since
*Export state*.

## Start a run

```bash
T=~/.dotfiles/agents/skills/review-desk/templates
D="$HOME/notes/owner/name/YYYY-MM-DD-review-replies"
mkdir -p "$D/raw"
```

Replace the example repository, PR or milestone, date, and pins with the run's
values. Resolve thread pins before running this full command sequence. If a
pin needs a lookup, write the target metadata first and fill in the pin before
analysis.

Threads (one desk per PR, including each PR in a stack):

```bash
cp "$T"/{core.js,shared.js,shared.css,option-1-inbox.html} "$D/"
cat > "$D/raw/meta.json" <<'JSON'
{"repo": "owner/name", "kind": "thread", "pr": 42, "pinnedSha": "<reviewed commit>",
 "branchHeadSha": "<current head>", "generated": "YYYY-MM-DD"}
JSON
gh api --paginate --slurp repos/owner/name/pulls/42/comments > "$D/raw/comments.json"
# Analyse into "$D/raw/replies.json"; optional avatars go in "$D/avatars/<login>.png".
python3 "$T/build.py" --desk "$D" && open "$D/option-1-inbox.html"
```

Findings:

```bash
cp "$T"/{core.js,shared.css,findings.html} "$D/"
cat > "$D/raw/meta.json" <<'JSON'
{"repo": "owner/name", "kind": "finding", "milestone": "milestone title",
 "generated": "YYYY-MM-DD"}
JSON
gh issue list --repo owner/name --milestone "milestone title" --state open \
  --json number,title,state,url,labels,body --limit 200 > "$D/raw/issues.json"
gh pr list --repo owner/name --state open --limit 200 \
  --json number,title,isDraft,state,headRefOid,url,body,files > "$D/raw/prs.json"
# Analyse into "$D/raw/checks.json".
python3 "$T/build-findings.py" --desk "$D" && open "$D/findings.html"
```

`build-findings.py` matches literal `closes #N` patterns in PR bodies (case
insensitive, whitespace allowed between `closes` and `#N`). It does not cover
all GitHub closing references. Reconcile candidates against GitHub. `--out`
overrides the desk as the data output location. `templates/raw/` has a complete
synthetic run of both kinds.
