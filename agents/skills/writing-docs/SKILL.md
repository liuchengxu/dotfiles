---
name: writing-docs
description: >
  Draft, update, or review a document that someone other than the author will read: design doc or ADR, proposal, runbook, spec or security model, README, API reference, incident report, summary, or shared note. Covers meaning, terminology, cold-reader closure, and per-type essentials. For GitHub issues, PR bodies, or review replies, use writing-issues-and-prs; its closure check uses the Stand alone section here. Not for narrow copyedits.
---

# Writing docs

Write for a reader who has the document and its links, but was never in the
session. Repository rules and templates come first. For a long formal document,
follow the requester's template or the genre's style.

## Every document

- Name the audience and what they need to learn, do, or decide. Lead with what they need first.
- Prefer updating an existing document, then a short message, then a new document.
- Keep hedges, conditions, scope, attribution, and requirement force. Do not change RFC 2119 keywords as a style edit or present proposals as current behavior.
- Check changed terms against the glossary, owning specs, and repository usage. Separate current, proposed, and historical meanings. Report conflicts rather than changing the glossary to fit a draft.
- Verify commands, flags, keys, paths, links, and examples against their source. Mark what you could not verify.
- Keep one owner for each maintained definition, rule, or workflow. Link to it from summaries and guides. Update touched text and affected references in scope. Report the rest. Do not expand a narrow edit to the whole document unless asked.

## Documentation and prose

Apply the prose tests to new or revised explanations, even if the contract
stays the same. A typo or local wording fix needs only a local read. Before
changing the meaning, name, or home of a maintained definition, rule, or
workflow, including a trigger or exception, inventory its references to set the scope:

1. Before reading existing text, state the intended meaning in one sentence and give the owner path and anchor. Treat existing wording as evidence, not authority.
2. Search known docs and the whole repo for names, anchors, and distinctive trigger terms. Record terms and paths. Read every hit, including aliases you discover.
3. Mark each passage **owner / cite / delete / keep(reason)**. Keep for an independent fact, one-way implication, referential definition, concrete example, dated quote, or separate actor, scope, or obligation. Truth alone is not enough.
4. Draft the owning text and citations together. Flag out-of-scope hits instead of editing them.
5. After editing, repeat the searches, reconcile each hit with its mark, and verify changed links and anchors. Use the final diff to name each changed document, its role, and unresolved hits in your reply.

- **Deletion test:** At draft time, name the reader question each new sentence answers. Delete it if nothing becomes harder to understand or incorrect. Explain review changes in the reply, not the document.
- **Mirror test:** Read surrounding and unchanged text and the owning glossary, spec, or runbook. Compare actor, trigger, obligation, scope, and exceptions, not wording. Update the owner when authorized and link elsewhere. Name genuine local differences and their scope. Keep a short linked safety or stand-alone reminder only when justified.
- **Final-state test:** State the current contract and needed rationale. Put decisions, history, alternatives, and review acknowledgements in the reply or ADR unless needed for the document's purpose, such as a dated record or migration. Inspect matches for `we decided`, `previously`, `no longer`, `as of this writing`, `formerly`, and `replaced`. Do not delete matches automatically.
- **Ownership:** State ownership only when headings, placement, and links (including reciprocal links) leave authority or scope unclear. Drop “This subsection owns the class definitions” if the glossary already links to them. Keep “This section owns their cryptographic relationship. T3 owns whether the deployment intended the guest” if readers could confuse the two.

For a narrow prose consultation, give reviewers only changed prose and relevant
references. Ask:

- Which additions can go without losing a requirement, qualification, needed explanation, or useful navigation?
- Which sentences just narrate structure or acknowledge a review?
- For each redundancy, which passages did you compare and what would a link lose? For each ownership statement worth keeping, what ambiguity does it resolve?

## Stand alone

- At first use, define, link, or remove finding IDs, `#N` references, bare SHAs, session shorthand, and codenames. Search before delivery. No “link later” placeholders.
- Mark introduced or renamed terms (`proposed`, `renamed from <old>`) wherever they could be mistaken for current vocabulary. Use chat and session links only as provenance.
- Pin sources when the document cites code or leaves the session. Put review, audit, runbook, and evidence pins near the top.
- **Published:** Give the SHA or version. Link `path:line` to that revision (GitHub: `/blob/<sha>/path#Ln`). Long or multi-repo docs may use `Source pins` (remote, branch, pushed SHA, dirty status). Keep inline links for line-sensitive findings and excerpts likely to be copied alone.
- **Unpublished or dirty:** Label it. Record the commit or base, save and hash the exact snapshot or patch and required untracked inputs, and cite `path:line` against that snapshot. Say if readers cannot access it. Do not invent a permalink or treat the base SHA as proof of working-tree contents.

## Plain words

- Keep identifiers and terms readers know, such as `tonic::Status` and beacon state. Use one name per concept and one meaning per name.
- Unpack shorthand into actor, action, and trigger or limit. “Durable retry” becomes “retry loop that persists across restarts.” Flag missing facts rather than guessing.
- Explain unfamiliar terms at first use through their practical effect: “vaultd stops retrying and waits for an operator (quarantined state).” Reuse the term. Repeat the explanation only in excerpts read alone.
- Reread without session context. Clarify hidden mechanisms, unexplained states, and ambiguous names. In review, say what each problem costs the reader.

## By type

Combine types as needed. Apply the summary checks whenever you draw on other sources.

- **Design doc or ADR:** Lead with what changed, what cannot change, and what must still hold. Give the approach or decision, final state, consequences, and trust assumptions. Compare credible alternatives on the same criteria. Map each invariant to existing or proposed enforcement and a test.
- **Proposal or decision request:** Lead with decider, ask, scope, and deadline.
  Give evidence before implementation detail. Separate asks that can be rejected
  independently. Compare the status quo and alternatives on the same criteria.
  Say which resources and commitments approval covers, what it excludes, and
  whether it can be reversed. Name an owner for each material risk. For a
  pilot, give its owner, duration, success and stop criteria, and what happens
  at expiry.
- **Runbook or operation guide:** Give prerequisites, then inline commands.
  Give an expected result or check after each state-changing or failure-prone
  step. Say what to retry, what not to rerun, and where to resume. Give destructive
  or irreversible steps preconditions and a confirmation point. State success
  before cleanup. Follow “Operational evidence” and flag unrecoverable gaps.
  Flag steps skipped, reordered, or substituted from the spec. Fill gaps
  without silently overriding spec decisions.
- **Spec or security model:** Specify observable behavior, inputs, outputs,
  failures, and requirement force. For security, list protected assets, actors,
  attacker capabilities and controlled inputs, trust boundaries, assumptions,
  guarantees, and excluded threats. Write the consumer's contract, not the
  current implementation.
  - **Security-model edit gate:** A refactor alone is not a reason to edit.
    For semantic edits, name the added, changed, missing, or incorrect claim and
    its evidence. Explicit editorial requests and reference fixes need no changed
    claim. Keep detail needed to explain boundaries, assumptions, guarantees,
    or limits. Link to the spec or code for enforcement. Omit module lists,
    call sequences, or setup narration that only mirror code. Keep qualifications
    and evidence gaps.
- **README or onboarding:** Say what it is, give one minimal start path, and link to next steps and deeper detail.
- **API reference:** Give the signature, inputs, outputs, errors, and edge cases. Use runnable examples. Document the contract, not the implementation.
- **Incident report:** Give impact, timeline, cause, mitigation, and corrective actions. Name system gaps, not individual blame. Give each action an owner and due date.
- **Summary of other sources:** Verify material claims against sources and later corrections. Keep qualifiers, scope, and strength of causal claims. Label your additions, assumptions, and estimates. Reconcile totals, units, and time windows. Keep quoted history verbatim under a dated banner.

## Reviewing a document

Lead with one verdict: Ready, Fix first, or Rework. Then one entry per finding,
with an ID (`D-01`) that stays stable across rounds:

- **Passage:** the quoted text and where it is.
- **Reader effect:** what goes wrong for the reader.
- **Suggestion:** the smallest change.
- **Action:** Blocking or Optional.

An editorial review does not certify technical correctness; technical
soundness belongs to `adversarial-review` or the repository's review skill.
