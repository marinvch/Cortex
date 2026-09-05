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

The four agent definitions and the lead's playbook were written from these pages. They are
**not kept here**: they name this machine's own paths and safety rules, and this repository
is meant to stay shareable and free of anyone's absolute paths (`tools/test/no-private-names.test.sh`
enforces exactly that, and caught them). They live in the private brain instead, under
`projects/homelab/claude-agents/`, alongside the live copies in `~/.claude/agents/` and
`~/.claude/skills/agent-team/`.

The shape, for anyone reading only this repo: one Opus architect that designs, splits work into
file-disjoint tasks and reviews without editing, plus Sonnet workers - a builder per file set, a
read-only verifier that runs the checks, and a read-only researcher that answers with cited
evidence. Agent teams are enabled by `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`.
