# 0035. A shared setup arrives by pull request, and a repository can keep its own version

**Date:** 2026-12-27
**Status:** accepted · issues #713 and #714

## Context

`/setup-repo` sets up one repository. An organisation that wants the same rules, skills, agents and hooks in
ten has to repeat it ten times, and nothing says which repository is on which version. A repository that
needs its own copy of one shared file simply diverges, and that looks the same as an accidental edit.

## Decision

1. **The setup is a git repository released by tag.** `fleet.json` lists the repositories and `shared/` holds
   the files. The content is read from the tag and the list from the checkout, so adding a repository needs
   no new release.
2. **`cortex fleet deliver <tag>` opens one pull request per repository and never merges, closes or
   force-pushes.** A pull request closed without a merge is a no, and that tag is not offered there again.
3. **What was delivered is recorded in the target**, in `.cortex/delivered.json`, by the same pull request.
   It is separate from the stamp record, whose entries are compared with Cortex's own templates.
4. **A shared file the repository changed is replaced, and the pull request names it.** An entry in
   `.cortex/exceptions.json` with a reason, an owner and a review date keeps the repository's version.
5. **An exception past its review date still holds.** It is reported, by `fleet status` and `/resume-work`.
6. **Files a team writes itself are never shipped whole.** `.claude/settings.json` may hold `hooks` alone, and
   those are merged. Briefs, `.gitignore` and workflows are refused.

## Alternatives rejected

| Option | Why not |
|---|---|
| Push to the default branch | Nobody in the repository would have agreed to it, and branch protection stops it anyway. |
| Merge when checks pass | A rule or a hook changes what every later session does there. A green build does not review that. |
| Submodule or subtree | Claude Code reads `.claude/` in place, so the files must be in the repository. Both also leave each team a git mechanism to learn. |
| Leave any changed file alone | An accidental edit would then freeze the file for good, with nothing said. |
| Let an exception lapse on its date | A file would be replaced on a day nobody chose. |
| Keep the record in the setup source | It would be wrong as soon as a pull request was closed or reverted. |

## Consequences

- Delivery needs GitHub and the `gh` command. Another host gets `fleet status` and no pull requests.
- The credential that delivers can write to every listed repository. It needs Contents and Pull requests
  (write) and Metadata (read), and no more.
- Each run clones every listed repository, one after the other. That is slow for a long list, and it is the
  price of deciding from what the repository holds now.
