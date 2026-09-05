---
name: agent-team
description: Run a coordinated agent team on this machine - an Opus "architect" teammate that designs, splits and reviews the work, plus Sonnet "builder", "verifier" and "researcher" teammates that implement, check and research while talking to each other over SendMessage. Use whenever the user asks for a team, teammates, "спусни екип", "пусни агенти", an architect/orchestrator plus workers, parallel implementation across several files, a parallel review, or a debug with competing hypotheses. Also read it before spawning any NAMED subagent, because with agent teams enabled a named subagent launches as a teammate. Source of truth is the official docs mirrored in /home/casaos/ai-os/docs/claude-code/.
---

# Running an agent team here

The main session (you) is always the **team lead**: the only one who talks to the human, the
only one who can spawn or shut down teammates. The lead is fixed for the session; it cannot be
delegated to a teammate. So "architect as orchestrator" means: you spawn `architect` first and
then *defer the technical decisions to it* while you keep the human loop.

Definitions live in `~/.claude/agents/`: `architect` (Opus, read-only, plans/assigns/reviews),
`builder` (Sonnet, edits its own files), `verifier` (Sonnet, read-only, runs the checks),
`researcher` (Sonnet, read-only, answers questions with evidence). Agent teams are enabled via
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` in `~/.claude/settings.json`.

## Before you spawn

- Check a lighter option is not enough. Sequential work, one file, or a lookup → a plain
  subagent or do it yourself. A team costs one full Claude session per teammate.
- Teammates share the working directory; there is **no worktree isolation**. The split must
  be file-disjoint. If it can't be, use fewer builders.
- Teammates do not see this conversation. Everything goes into the spawn prompt and the tasks.
- Teammates start with the lead's permission mode and their prompts bubble up to you.

## Spawn sequence

1. **Architect first**, with the full task, constraints, and what "done" means:
   `Agent(subagent_type: "architect", name: "architect", prompt: "...")`. Ask it to read the
   code, write the design, create the tasks with `TaskCreate`, and report the split back to
   you *before* implementation starts. This is the moment to steer.
2. **Then the workers**, each with a name the others can address:
   `builder-<area>` (one per disjoint file set, usually 2-3), `verifier`, and `researcher`
   only if there is genuinely unknown territory. Each spawn prompt says: who the architect is,
   who the other teammates are and what they own, which tasks to claim first.
3. Tell every teammate the names of the others in its spawn prompt. The sibling roster is a
   snapshot at start, so agents named later are unknown to earlier ones unless you say so.

## While it runs

- **Wait for teammates.** Do not start implementing yourself. If you catch yourself editing a
  file a builder owns, stop.
- Messages arrive automatically; you don't poll. Idle notifications carry the final answer.
- Route decisions through `architect`; route questions about facts to `researcher`; route
  "is it really done?" to `verifier`. Relay to the human only what changes their decision.
- Task status can lag. If a task looks stuck, ask the builder by name, then update the task.
- Stop early is a known failure: if the architect declares victory with tasks still open,
  tell it to keep going.

## Finishing

- Ask `verifier` for a final full-suite run, then `architect` for the synthesis.
- Shut teammates down by name ("ask builder-api to shut down"). Team directories under
  `~/.claude/teams/` are removed when the session ends; tasks under `~/.claude/tasks/` persist.
- Report to the human in your own words: what was built, the verification evidence, what was
  left out. Their approval, not a teammate's message, is what authorises anything risky.

## Machine-specific rules teammates must inherit

These are in each definition, but repeat them in the spawn prompt for anything that touches
the server: no image-wide Docker pruning; no git clean or hard reset in `/home/casaos/ai-os`;
never rewrite the md0 mirrors; `docker stop -t 120 homeassistant`; every change to system
files, units or containers is proposed to the human first.

## Model selection order (docs, v2.1.251+)

spawn-prompt model → definition `model` → `CLAUDE_CODE_SUBAGENT_MODEL` → lead's model.
The definitions pin `architect` to `opus` and the rest to `sonnet`; naming a model in the spawn
prompt overrides that for one teammate. Teammates inherit the lead's effort level, so run the
lead at least at `medium` when spawning a team, or the Sonnet builders get the lead's `low`.

## Known limitations (docs)

No `/resume` of in-process teammates; no nested teams; one team per session; teammates cannot
run background subagents; split-pane mode needs tmux (in-process is the default and works in
any terminal).
