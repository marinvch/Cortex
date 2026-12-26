---
type: reference
title: Cross-agent & teams — how Cortex works with Claude, Copilot, Gemini
updated: 2026-12-26
tags: [reference, teams, agents]
---

# Cross-agent & teams

Two questions answered: (1) how a brand-new user makes Cortex work on a project, and (2) how it
holds up when a team uses different AI agents (Claude, GitHub Copilot, Gemini, Cursor…).

## The core idea: one brain file, many readers

There's an emerging convention that every coding AI reads a project-instructions file. They use
different filenames, so Cortex keeps the **real content in `AGENTS.md`** and drops a tiny **shim**
for each tool that just says "read AGENTS.md":

| AI agent | Reads `AGENTS.md` | Cortex writes |
|---|---|---|
| Claude Code | only with no `CLAUDE.md` present; some sessions cannot | `CLAUDE.md` → `@AGENTS.md` |
| Gemini CLI | only if configured; default is `GEMINI.md` | `GEMINI.md` → "see AGENTS.md" |
| GitHub Copilot | on some surfaces: the Copilot table in [`docs/reference/team.md`](../docs/reference/team.md#using-cortex-with-copilot-gemini-cli-or-codex) lists them | nothing from `/setup-repo` |
| Cursor | yes, nested too | nothing from `/setup-repo` |
| Codex / Zed / Windsurf / Amp / Aider / Jules | yes | nothing |

One source of truth, no copies to drift. `/setup-repo` writes the two shims. `bash
tools/cortex-init.sh` also writes `.github/copilot-instructions.md`, for the Copilot surfaces that
skip `AGENTS.md`, and `.cursor/rules/project.mdc` for older versions of Cursor.

Path-scoped rules are nested `<dir>/AGENTS.md` files (`/write-area-brief`), which every agent above
reads, not `.claude/rules/`, which only Claude Code reads.

**Skills** live in `.claude/skills/`, read by Claude Code, Copilot in VS Code and Cursor. Codex and
Gemini CLI read only `.agents/skills/`, so for a team that uses them `/suggest-skills` writes an
identical copy there, and a drifted copy is reported. ADR 0031 has the support table and the
reasons.

## New user — making it work on a project (zero prior knowledge)

1. **Get Cortex** — clone the vault; run `bash tools/cortex-sync-skills.sh` to expose the rituals.
2. **Open the project repo** and run **`/setup-repo`**. This is the "discover the architecture"
   step — it indexes the repo, asks once, and writes the context layer
   (`AGENTS.md` and the agent shims). `/suggest-skills` then offers `/plan-feature` and `/investigate-bug`.
3. **Work the cycle:** `/plan-feature` (plan first) → approve → implement → log decisions.
4. That's it. You didn't need to know the architecture up front — `/setup-repo` discovered it
   and wrote it down for you (and for every other agent).

### Which skills you actually need
- **Per repo:** `/setup-repo` (once), then `plan-feature` + `investigate-bug` where `/suggest-skills` wrote them.
- **Personal vault:** `personal-setup` (once), `daily-plan`, `quick-note`, `weekly-review`, `audit-notes`, `retrospective`.
- Everything else is optional. Don't add skills you won't run — see [[operating-principles]].

## Team — different people, different agents

This is the important part. Split it into two layers:

**Shared layer = the repo (committed to git).**
`AGENTS.md` + the shims live in the repo and get committed. So:
- You (Claude) run `/setup-repo` once and commit the result.
- Your colleague on **Copilot** pulls the repo → Copilot in VS Code, the CLI, the cloud agent and
  github.com review read `AGENTS.md` directly → same project knowledge. Other Copilot chat and IDE
  review do not read it, and whether a pointer reaches them is not measured.
- The third dev on **Gemini** pulls → Gemini reads `GEMINI.md` → same knowledge.
- Nobody re-discovers the architecture. One person writes the brain; everyone's agent reads it.

**Private layer = each person's vault (never committed).**
Your personal Cortex vault (`context/`, `notes/`, `daily/`…) is yours alone and gitignored. Your
colleagues don't have it and can't see it. Each teammate keeps their own private vault if they want
one. So personal knowledge never crosses people — only the project brain is shared, on purpose.

```
        SHARED (in the repo, committed)            PRIVATE (each person's machine)
   ┌─────────────────────────────────────┐     ┌──────────────┐ ┌──────────────┐
   │ AGENTS.md  (the project brain)       │     │ your vault   │ │ colleague's  │
   │ ├─ CLAUDE.md      → Claude  (you)    │     │ context/     │ │ (optional)   │
   │ ├─ (read directly) → Copilot (dev B) │     │ notes/       │ │              │
   │ └─ GEMINI.md      → Gemini  (dev C)  │     └──────────────┘ └──────────────┘
   └─────────────────────────────────────┘        never shared unless copied by hand
```

### Claude Code's auto memory is a third store

Claude Code also keeps notes of its own, per user and on one machine. Nobody reviews them and no
teammate gets them. Which fact goes where:

| The fact is about | It goes in |
|---|---|
| you, your preferences, this machine | auto memory |
| the code: why it is this way, what it cost to learn | `.cortex/memory/`, by `/end-of-day-summary` |
| a rule every session must hold | `AGENTS.md`, root or scoped |
| a decision that is costly to undo | `docs/adr/`, by `/define-terms` |

One fact, one store. A lesson about the code that sits only in auto memory is lost to everyone else.

### Keeping the shared brain healthy in a team
- **One source of truth.** Only `AGENTS.md` holds real content; shims just point to it.
- **Update it in pull requests.** When conventions or architecture change, edit `AGENTS.md` in the
  same PR — code review keeps it honest, like any other file.
- **Decisions go in `docs/adr/`** (committed, one file each, written by `/define-terms`), so the
  whole team sees why a call was made and every ritual that reads decisions finds them. A repo that
  already has a `docs/decisions.md` keeps it as history and adds new ones to the ADR directory.
- **Skills are a bonus, not a requirement.** Claude users get `/plan-feature`; others just follow
  the same rules written in `AGENTS.md`. No one is blocked by their tool choice.

> Bottom line: agents differ, the brain doesn't. Project knowledge is shared through the repo and
> read by every tool; personal knowledge stays on each person's machine and never crosses.
