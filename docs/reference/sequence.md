# The setup sequence

What to run, in what order, and what to run per change. `/resume-work` reads the same sequence
off disk, so you rarely need this page.

## The order, and how to stop guessing at it

A list of commands is a menu, not an answer. **`/resume-work` reads the repo you are standing in
and tells you the one command to run now** — every ✓ traced to a file on disk, never to something
a model thinks it did last session:

```
/resume-work
```

```
  ✓ Index the codebase              .cortex/index/index.json is present
  ✓ Read the ranked findings        .cortex/findings/2026-08-23.md
  · See the repo as a graph         (optional)  /repo-map
  → Write the context layer         root AGENTS.md, the shims, CONTEXT.md, docs/adr/
                                    /write-context-docs
    Give critical areas a brief     /write-area-brief <dir>
    Add skills that fit this stack  /suggest-skills
```

Every CLI prints that same `Next →` line when it finishes, so the sequence is never something you
have to come back here to look up. The full sequence, in order:

| # | Command | Does | Skip it when |
|---|---|---|---|
| 0 | `/migrate-legacy-engine` | harvest a retired `.ai-os/` engine's memory first | there is no `.ai-os/` |
| 1 | `/setup-repo` | index → findings → the loop → one confirmation → everything below, in one pass | never — this is the entry point |
| 2 | `/repo-map` | the repo as one offline HTML page: overview, map, structure, files, areas, gaps | you would rather read the report |
| 3 | `/trim-agent-docs` | slim the `AGENTS.md`/`CLAUDE.md`/`.cursorrules` that were already here | the repo had none |
| 4 | `/write-context-docs` | write the context layer you picked | — |
| 5 | `/write-area-brief <dir>` | a scoped `AGENTS.md` leaf per area that earns one | no area holds real invariants |
| 6 | `/suggest-skills` | skills proposed from what the index detected | — |
| 7 | `/summarize-files` | semantic summaries on top of the index (costs tokens) | you already know the repo |
| — | `/setup-repo`, report only | step 1 without the writing: index, report, offer the context layer | you want the whole pass |
| 8 | `/end-of-day-summary` | end-of-day digest into the repo's committed `.cortex/memory/` | — |

**Step 3 goes before step 4, not after.** `/write-context-docs` is brownfield-safe and will not
clobber a curated `AGENTS.md` — which means you end up with your file *plus* an
`AGENTS.generated.md` and a merge to do by hand. Slimming first leaves one file.

And per change, which is a lookup rather than a sequence:

| When | Run |
|---|---|
| starting a risky feature | `/design-spec` |
| before touching files | `/change-impact <files>` |
| one agent or the team? | `/change-impact <files> --size` |
| before committing | `/review-change` |
| chasing a bug you cannot explain | `/debug-issue` |
| back after time away | `/whats-changed` |

## Use it on your other projects

This is the part that makes any AI coding agent faster and safer on a specific codebase.

**Step 1 — open the project repo** (in Claude Code / Cowork, or a terminal).

**Step 2 — give it a brain.** Two options:

- **Deep (recommended), AI-driven** — in Claude Code / Cowork, run:
  ```
  /setup-repo
  ```
  It indexes the code, asks once, and writes a real `AGENTS.md` (stack, architecture, conventions,
  gotchas), the agent shims and the rest of the loop. `/suggest-skills` adds skills that fit the stack.

- **Fast, deterministic** — from a terminal inside the repo:
  ```bash
  bash /path/to/cortex/tools/cortex-init.sh
  ```
  Detects the stack (package manager, framework, language, scripts, tsconfig, lint/CI, source dirs),
  scaffolds `AGENTS.md` + shims + skills, and **suggests relevant skills** for your stack.

**Step 3 — if the repo has an OLD engine** (`.ai-os/`, `.github/ai-os/`): both paths detect it and
tell you to run **`/migrate-legacy-engine`** first — it harvests the old memory into `AGENTS.md`, then
removes the cruft, so no knowledge is lost. An MCP server registered as `ai-os` whose command is
Cortex's own `mcp/server.js` is not that engine, and neither path treats it as one.

**Step 4 — register it with your vault** (optional, metadata only — no code leaves the repo):
```bash
bash /path/to/cortex/tools/cortex-init.sh --register-to-vault /path/to/your-vault
```
Now the repo shows up in the **Repos** tab of `cortex.html`.

**Step 5 — commit the brain** (`AGENTS.md` + shims) so your whole team's agents share it.

**Working in a critical area?** Run `/write-area-brief <dir>` to give it a deep, scoped `AGENTS.md` leaf
(auth, billing, a pipeline) so agents load narrow context — faster and less drift. Starting a risky
feature? `/design-spec` runs a brainstorm → spec → plan grounded by the brain.

> **Brownfield-safe:** a curated `AGENTS.md`/`CLAUDE.md` is never clobbered (you get
> `AGENTS.generated.md` to diff), existing files back up to `*.bak`, and it warns if a generated
> file is gitignored. Run `bash tools/cortex-init.sh --help` for all flags.

## The rituals

Plain `SKILL.md` files in `skills/`. Say "run my personal-setup skill" in Cowork/Claude Code, or run
`bash tools/cortex-sync-skills.sh` to expose them as `/slash` commands. Use the script rather than
`cp -r`: the mirror is gitignored, so nothing keeps it current, and a copy never removes anything
or refreshes a skill that changed. `--check` reports the drift without writing.

The README lists the five rituals a codebase user runs most, as a declared subset that states its
own size and the total. The complete table — every ritual and when to run it — lives in
[`AGENTS.md`](../../AGENTS.md#the-rituals) and is the single source of truth. Which pairs are *not*
interchangeable is in [`references/choosing-a-ritual.md`](../../references/choosing-a-ritual.md). The README used to carry a second table of 20 rows that read as the list. Ten
skills were missing from it and nothing caught that, because a partial copy and a complete one look
identical until you count them. A subset that says it is a subset cannot drift that way; one that
does not, always does.

When you do not know which ritual you want, that is `/resume-work`. Each ritual's old name, from
before 3.0.0, is in [docs/renamed-rituals.md](../renamed-rituals.md).
