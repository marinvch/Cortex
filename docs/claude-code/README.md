# Claude Code docs mirror

Official documentation from https://code.claude.com/docs, downloaded 2026-09-05 as the
markdown the site serves at `<page>.md`. Re-fetch with:

```bash
for p in agents sub-agents agent-teams; do
  curl -sL "https://code.claude.com/docs/en/$p.md" -o "docs/claude-code/$p.md"
done
```

| file | what |
|---|---|
| `agents.md` | Overview: subagents vs agent view vs agent teams vs workflows |
| `sub-agents.md` | Subagent definition format (frontmatter, tools, model, memory) |
| `agent-teams.md` | Agent teams: lead, teammates, task list, mailbox, limits |

## Team built from these docs

`team/` holds the versioned copy of what is installed live in `~/.claude/agents/` and
`~/.claude/skills/agent-team/`:

- `architect.md` - Opus, read-only orchestrator: designs, splits into file-disjoint tasks,
  assigns, reviews, synthesizes
- `builder.md` - Sonnet implementer; one per disjoint file set, talks to other builders
- `verifier.md` - Sonnet read-only checker; runs the suite, reports with real output
- `researcher.md` - Sonnet read-only fact-finder; answers with `file:line` evidence
- `agent-team-SKILL.md` - the lead's playbook: spawn order, what to put in prompts, limits

Agent teams are enabled by `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` in `~/.claude/settings.json`.
The live copies win; if they diverge from `team/`, copy live → here, not the other way.
