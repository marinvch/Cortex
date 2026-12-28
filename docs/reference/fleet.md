# One setup in many repositories

For a team lead or administrator who wants the same Claude rules, skills, agents and hooks in several
repositories. You keep them in one repository and release them by tag. `cortex fleet` then opens a pull
request in each repository that is behind. People merge; Cortex never does. The reasons are in
[ADR 0035](../adr/0035-a-shared-setup-arrives-by-pull-request.md).

It is tested against local git repositories with a stand-in for GitHub. Try it on one real repository first.

## 1. Make the setup source

A git repository with a list and a folder:

```
fleet.json
shared/
  .claude/rules/testing.md
  .claude/skills/deploy/SKILL.md
  .claude/hooks/check.sh
  .claude/settings.json        # hooks only
```

```json
{
  "format": 1,
  "repositories": ["https://github.com/your-org/api", "https://github.com/your-org/web"]
}
```

A file under `shared/` lands at the same path without `shared/`. Commit, then release it: `git tag v1.0.0`.

Refused, because each team writes its own: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.gitignore`, `.gitattributes`,
`.mcp.json`, `.github/copilot-instructions.md`, `.claude/settings.local.json`, anything in `.cortex/`, and
workflows. Put a shared rule in `.claude/rules/`. `shared/.claude/settings.json` may hold `hooks` and nothing
else; its entries are added to the team's own.

## 2. See where each repository stands

```bash
node <cortex>/mcp/cortex.js fleet status        # from the setup source; --tag, --source, --json
```

For each repository: the version it has, what is missing or changed, the open delivery, and exceptions past
their review date. It changes nothing.

## 3. Deliver

```bash
node <cortex>/mcp/cortex.js fleet deliver v1.0.0 --dry-run
node <cortex>/mcp/cortex.js fleet deliver v1.0.0
```

It needs the [GitHub CLI](https://cli.github.com), signed in. Each repository behind the tag gets a branch
`chore/cortex-v1.0.0` and one pull request that lists what is added, updated, replaced and removed. Run again,
it opens nothing twice. A pull request you close without merging is not opened again for that tag.

Exit code 1 means at least one repository failed; the others were still done. 2 means nothing was started.

From CI, check out the setup source with its tags (`fetch-depth: 0`) and use a GitHub App with **Contents** and
**Pull requests** (write) and **Metadata** (read) on the listed repositories, and nothing more. Git and `gh`
must both be signed in as it.

On the `work` profile only [approved destinations](privacy.md#approved-destinations-on-work) are reached, so list
your git host and `api.github.com`. `lab` delivers nothing.

The same `fleet.json` can feed [a map across the repositories](cross-repo-map.md).

## 4. Keep one repository's own version

In that repository, commit `.cortex/exceptions.json`:

```json
{
  "format": 1,
  "exceptions": [
    {
      "item": ".claude/rules/testing.md",
      "reason": "This service has no unit tests yet",
      "owner": "payments-team",
      "review": "2027-03-01"
    }
  ]
}
```

`item` is a file or a directory. All four fields are required, and a file with an invalid entry stops delivery
to that repository. After the review date the exception still holds, and `fleet status` and `/resume-work`
list it. Without an exception, a shared file changed here is replaced, and the pull request says so.
