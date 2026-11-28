---
name: writing-docs
description: >
  Draft, update, or review a document that someone other than the author will read: design doc or ADR, proposal, runbook, spec or security model, README, API reference, incident report, summary, or shared note. Covers meaning, terminology, cold-reader closure, and per-type essentials. For GitHub issues, PR bodies, or review replies, use writing-issues-and-prs; its closure check uses the Stand alone section here. Not for narrow copyedits.
---

# Writing docs

Write for a reader who has the document and its links, but was never in the
session. A repository's own documentation rules and templates come first; this
skill fills in where they say nothing. For a long formal document, such as a
full RFC or an audit report, follow the requester's template or the genre's
house style.

## Every document

- **Reader and purpose.** Identify the intended reader and what the document
  must help them understand, do, or decide. Lead with the content they need
  first.
- **Smallest artifact.** Extend the existing home before writing a new guide,
  summary, or catalog: an update, then a short message, then a new document.
- **Compression keeps meaning.** Rewording keeps hedges, conditions, scope,
  attribution, and requirement force (optional, recommended, required,
  prohibited). In a document that uses RFC 2119 keywords, never change one as
  a style edit. Do not present a proposal as current behavior.
- **Terminology.** Check the meaning of changed key terms against the
  glossary, owning specs, and established usage; search the repository for
  conflicting uses. Keep current, proposed, and historical uses apart. Never
  change a glossary to make a draft agree; report the conflict.
- **Verify against source.** Check commands, flags, configuration keys, paths,
  links, and examples against the repository or the source they describe. Mark
  anything you could not verify.
- **One authoritative home.** Keep each maintained definition, rule, or workflow
  in one place; link to it from summaries and guides.

On an update, fix the touched section and the references that depend on it,
within the requested scope. Report other affected material; do not turn a
narrow edit into a whole-document pass unless asked.

## Documentation and prose

Apply the prose tests below to new or revised explanations and paraphrases,
even when the contract is unchanged. A typo or local wording fix needs only a
local read. Before changing a maintained definition, rule, or workflow's
meaning, name, or home — including its triggers or exceptions — run this
inventory; its result is the change's scope:

- State the intended meaning in one sentence (owner path and anchor) before
  reading existing text, so existing wording stays evidence, not authority.
- Search the docs cluster — explicit paths, plus repo-wide searches for the
  subject's names, anchors, and distinctive trigger terms. Record terms and
  paths. Inspect each hit, including alias hits the search discovers.
- Mark each passage **owner / cite / delete / keep(reason)**. A keep needs a
  reason beyond truth: independent factual claim, one-way implication,
  referential definition, concrete example, dated quotation, or a separate
  requirement (different actor, scope, or obligation).
- Draft the owning text and the citation set together; flag hits outside the
  authorized scope instead of editing them.

After editing: repeat the searches and reconcile every hit with its mark,
verify changed links against real anchors, and write the reply from the final
diff — name each changed document and its role, and disclose unresolved hits.
Apply the deletion test while drafting each sentence, not only afterwards.

Three prose-specific tests:

- **Deletion test.** For each added sentence, name the reader question it
  answers; then temporarily delete it and ask what becomes harder or wrong.
  "Nothing" means remove it. "It shows we addressed the review" belongs in the
  review reply, not the document.
- **Mirror test.** Read the passages in context, including relevant surrounding
  and unchanged text and the authoritative glossary, spec, or runbook. Compare
  meaning, not wording: actor, trigger, obligation, scope, and exceptions.
  Put needed updates in the canonical owner when authorized; elsewhere, link
  instead of restating the same contract. Distinguish drift from genuine local
  behavioral differences: state their scope and difference. A short safety or
  independent-reader reminder may stay when justified; link to the owner.
  If both sides already link to each other and leave no ownership ambiguity,
  an "X owns Y" sentence adds nothing — the links are the ownership claim.
- **Final-state test.** The text describes the current contract and the
  rationale a reader needs, not the editing session. Decisions, history,
  alternatives considered, and review acknowledgements belong in the reply or
  the ADR; retain history where the document's purpose requires it (a dated
  record, migration guidance). Search for "we decided / previously / no
  longer / as of this writing / formerly / replaced" to find candidates — the
  matches are candidates to inspect, never auto-deletions.

An ownership or structure-narrating sentence earns its place only when it
resolves a plausible ambiguity about scope or authority that headings,
placement, and links leave unresolved. Contrast: "This subsection owns the
class definitions; the glossary links to them" (remove — the glossary row
already says "see the GATE-01 definition") versus "This section owns their
cryptographic relationship; T3 owns whether the deployment intended the
guest" (keep — it separates two adjacent owners a reader could confuse).

When consulting model reviewers on changed prose, ask: which added sentences
can be deleted without losing a requirement, qualification, necessary
explanation, or useful navigation? Which passages narrate organization or
acknowledge a review request without helping the reader? For each redundancy
finding, which two passages did you compare, and what would the reader lose
if one became a link? For each ownership statement worth retaining, what
ambiguity does it resolve? Keep a
narrow consultation to the changed prose and its relevant references.

## Stand alone

A session hides state: prior findings, local files, renames, tentative terms.
Move that state into the document.

- Define finding IDs, `#N` references, bare SHAs, session shorthand, and
  codenames at first use, link them, or remove them. Search for them before
  delivery. No "link later" placeholders.
- Tag introduced or renamed terms (`proposed`, `renamed from <old>`) wherever
  a reader could take them for the codebase's current vocabulary.
- Chat and session links are provenance only, never required context.

A document that references code, or that leaves the session (shared HTML,
review notes, runbooks, hand-offs), must also carry its provenance:

- Reviews, audits, runbooks, and evidence documents carry the source commit
  SHA or version near the top.
- Replace each bare `path:line` with an immutable permalink in the host's
  format (on GitHub, `/blob/<sha>/path#Ln`). A long or multi-repository
  document may resolve them through a `Source pins` section instead (remote,
  branch, pushed SHA, dirty status); keep inline permalinks for line-sensitive
  findings and for excerpts likely to be copied without that section.
- Never present an unpushed or dirty SHA as immutable evidence.

## Plain words

- Keep code identifiers and technical terms the intended reader already knows:
  `tonic::Status`, beacon state, typed errors, acceptance testing.
- Expand session shorthand that hides behavior: name the actor, action, and
  relevant trigger or limit. "Durable retry" → "a retry loop that persists
  across restarts." Do not invent missing details; flag them.
- Anchor unfamiliar necessary terms at first use with their practical meaning:
  "vaultd stops retrying; recovery waits for an operator (quarantined
  state)." Then reuse the term; repeat the anchor only in independently read
  excerpts.
- Use one name per concept; do not use that name for another meaning nearby.
- Before delivery, reread behavior and state descriptions without session
  context. Check for hidden mechanisms, unexplained states, ambiguous names,
  and session shorthand where source terminology is clearer. Fix each or
  flag missing facts.
- In reviews, apply this pass; report concrete reader effects in existing
  findings.

## By type

Combine entries when a document spans types. Apply the summary checks to any
document built from other sources.

- **Design doc or ADR.** The problem in a few bullets: what changed, what
  cannot change, what must still hold. Then the approach or decision, and its
  consequences. Describe the final state, not the path that got there. Compare
  credible alternatives on the same criteria. Map each invariant to its
  existing or proposed enforcement and test. State trust assumptions.
- **Proposal or decision request.** Lead with the decider, the ask, its scope,
  and the deadline, then the evidence for the decision before implementation
  detail. One approval boundary per independently rejectable ask. Compare the
  status quo and alternatives on the same criteria. Bound the resources and
  commitments approval authorizes; state what it does not authorize and
  whether it can be reversed. Name material risks with owners. For a pilot,
  name its owner, duration, success and stop criteria, and what happens at
  expiry.
- **Runbook or operation guide.** Prerequisites, then the commands inline.
  After each state-changing or failure-prone step, the expected result or
  check. Name what can be retried, what must not be rerun, and where to
  resume. Give each destructive or irreversible step its preconditions and a
  confirmation point. State the success criterion before cleanup. Plan and
  record evidence by the "Operational evidence" rule; name evidence that
  cannot be recovered as a gap. A runbook derived from a spec flags each
  skipped, reordered, or substituted step; it may fill a gap in the spec, but
  must not silently replace a spec decision.
- **Spec or security model.** Observable behavior, inputs, outputs, failure
  cases, and requirement force. For security claims, name the protected
  assets, actors and attacker capabilities, attacker-controlled inputs, trust
  boundaries, assumptions, guarantees, and excluded threats. Describe what the
  consumer needs, not what the current implementation happens to do.
- **README or onboarding.** What it is, one minimal path to start, and where
  to go next. Link out for depth.
- **API reference.** The signature, inputs, outputs, error behavior, and edge
  cases, with examples that can be copied and run. The contract, not the
  implementation.
- **Incident report.** Impact, timeline, cause, mitigation, and corrective
  actions. Frame causes as system gaps, not individual blame. Give each action
  an owner and a due date.
- **Summary of other sources.** Check each material claim against its source,
  including later corrections. Do not strengthen the sources: no lost
  qualifiers, broader scope, or stronger causality. Label your own additions,
  assumptions, and estimates as yours. Totals, units, and time windows must
  reconcile. Keep a quoted historical record verbatim behind a dated banner.

## Reviewing a document

Lead with one verdict: Ready, Fix first, or Rework. Then one entry per finding,
with an ID (`D-01`) that stays stable across rounds:

- **Passage:** the quoted text and where it is.
- **Reader effect:** what goes wrong for the reader.
- **Suggestion:** the smallest change.
- **Action:** Blocking or Optional.

An editorial review does not certify technical correctness; technical
soundness belongs to `adversarial-review` or the repository's review skill.
