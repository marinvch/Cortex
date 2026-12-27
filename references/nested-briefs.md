---
type: reference
title: Nested briefs — scoped AGENTS.md for critical parts
updated: 2026-12-26
tags: [reference, framework, agents]
---

# Nested briefs — one spine, deep leaves

A repo's brain is **one root `AGENTS.md`** plus, for the few critical parts, a **scoped `AGENTS.md`
leaf inside that directory.** Same filename, nested — never a sprawl of per-topic files
(`architecture.md`, `conventions.md`, …); that was the old engine, and Cortex retired it.

## Why
- **Speed + cost.** An agent fixing a webhook bug loads root (small) + the webhook leaf (focused),
  not a 500-line monolith. Less context = fewer tokens, faster, cheaper.
- **Less drift.** Narrow scope physically keeps the model on the part it's editing.
- **Obvious home for new facts.** A gotcha about RAG goes in the RAG leaf, not a growing root pile.

## How agents find leaves
- **The routing table, everywhere.** The root's *Where to look* table says "auth → `…/auth/AGENTS.md`".
  It is the one route every agent has, so the wording of a row decides whether a leaf is ever read.
- **Claude Code reaches a leaf only through that table** in a repo Cortex set up. It loads a nested
  `AGENTS.md` by itself only when no `CLAUDE.md` is in the working directory or above it, and the
  shim is one. A developer can turn loading on with the *Project instructions* setting,
  `claude-md-and-agents-md`, in their own settings; a project cannot set it.
  [ADR 0021](../docs/adr/0021-cortex-ships-no-mod-and-keeps-the-claude-md-shim.md) has why the shim
  stays.
- **Codex, Cursor and Copilot** also load a nested `AGENTS.md` by proximity. The table in
  [ADR 0031](../docs/adr/0031-one-instruction-file-and-a-skills-copy-for-agents-that-need-it.md)
  has each one's rule.

## The rule: split only where it earns its keep
Create a leaf only for areas that are **critical, high-churn, or hold an invariant an agent could
break** (auth, billing/webhooks, data layer, a pipeline). Most directories need none. If it has no
gotcha or invariant, don't split it.

## Discipline
- Root = global (commands, conventions, dev cycle, the routing table). Leaf = local (flow, invariants,
  gotchas, change checklist). **No fact in two places** — move it, don't copy it.
- Every leaf links UP to root and never restates it.
- Update a leaf in the **same PR** as the code it documents — that's what stops it drifting.
- Add one with `/write-area-brief <dir>`. `/setup-repo` nominates candidates on install.

> See [[vault-architecture]] (the four layers) and [[operating-principles]] (split only what earns it).
