---
type: reference
title: Choosing a ritual — which pairs are not interchangeable
updated: 2026-12-26
tags: [reference, framework, agents]
---

# Choosing a ritual

The complete list is the table in [`AGENTS.md`](https://github.com/marinvch/Cortex/blob/master/AGENTS.md#the-rituals), one line each. This page is
for the cases that line does not settle: two rituals that look alike, or one that has to come first.
When you do not know which one you want, that is `/resume-work`.

- **On a repo that has never seen Cortex, that is `/setup-repo`** — working project or brand new, the
  same command. It indexes, reports, and stamps the whole artifact chain in one pass behind one
  confirmation, handing off to `/write-context-docs`, `/write-area-brief` and `/suggest-skills` where those
  already own the writing. The ritual table is a menu and a menu is not an answer; the front door is.
  `index/lib/loop.mjs` decides what a repo is missing and `index/cortex-loop.mjs` prints it.
- **When you are mid-sequence and lost, that is `/resume-work` too.** It reads state off disk and names
  the single next command, which is the right question once `/setup-repo` has run and something was
  deferred. `node index/cortex-view.mjs .` shows the same sequence as a **Next steps** tab beside
  the repo's import graph.
- **`/setup-repo` has a report-only path.** The full pass indexes, reports, offers, and then closes
  the artifact chain — `REVIEW.md`, the PR review workflow, the verification block, the verifier,
  the agent team, `intent/`, the hooks, the evals, the bands. Ask for a report only to *look* at a
  repo without being walked to a served one.
- `/debug-issue` and `/review-change` both read the context layer and are not interchangeable:
  review judges a **change** you already made, diagnosis hunts a **symptom** you cannot explain. The
  overlap is diagnosis's first step, where it borrows the review evidence to rank its hypotheses.
- **Five rituals are typed, never reached from a request**: `/quick-note`, `/daily-plan`, `/weekly-review`,
  `/retrospective` and `/register-projects` carry `disable-model-invocation`, beside the once-only
  ones. A ritual that hands off to one tells the user to type it.
  [ADR 0025](../docs/adr/0025-the-collection-is-sized-by-use.md) has the measurement.
- `/change-impact` and `/ask-another-repo` both answer "who uses this". The first reads this repo's imports; the
  second reads a committed map of calls between repositories, and needs a team that keeps one.
- `/migrate-legacy-engine` **harvests the old memory store into `AGENTS.md` before deleting anything.**
  Harvest first, delete second — otherwise knowledge is lost across the breaking change.
- `/design-spec` is the heavyweight path; `/plan-feature` (written by `/suggest-skills`) stays the
  lightweight one for routine tickets.
- `/register-projects` never lets company code into a `home` vault — that's the
  vault firewall in [`templates/vault-AGENTS.md`](../templates/vault-AGENTS.md), not a style preference.
- `/write-area-brief` nests one filename (`AGENTS.md`), never a sprawl of per-topic files. Split only
  where a real invariant or gotcha lives.
- `/trim-agent-docs` targets **other repos**; `/audit-notes` targets a vault. It never deletes
  prose on its own authority. `/write-agent-docs` is its other half — the discipline for **writing**
  an agent-facing document, reached before authoring a brief or a skill, not after an audit calls it
  bloated.
- **`/resume-work` is the front door to the context-gap rituals**, and it exists because they were not
  being reached. A session that opens on work in flight asks "what's left" as a question to the
  model, when it is a question for the repo — the branches, the open PRs, `.cortex/memory/` and
  `cortex-next.mjs` all answer it off disk. Resume reads those, states the state, and routes to
  whichever of `/end-of-day-summary`, `/handover-notes`, `/whats-changed` or `/merge-work` the answer calls for.
- `/handover-notes`, `/end-of-day-summary` and `/whats-changed` all move context across a gap and are **not**
  interchangeable. The cut is in-flight state versus durable knowledge: `/handover-notes` writes
  ephemerally to the OS temp dir for the *next agent right now*, `/end-of-day-summary` commits what a future
  reader of the codebase needs, `/whats-changed` writes nothing and reads. Running `/handover-notes` alone on
  a day that taught you something loses the lesson.
- `/story-map` and `/whats-changed` both answer a project manager and are not interchangeable:
  one says where each epic stands against the code, the other what happened since a date. The pm
  role pack carries `/story-map` only, because `/whats-changed` runs a script; `/story-map` covers
  the catch-up there through the `catch_me_up` tool.
- `/define-terms` writes a `CONTEXT.md` **in the target repo** — that repo's glossary of terms.
  It is *not* a vault's `context/` (who you are), and its ADRs are *not* `decisions/log.md`
  (your personal decisions). Same word, two different things; never merge them.

Related: [[operating-principles]] · [[nested-briefs]]
