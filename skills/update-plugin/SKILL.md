---
name: update-plugin
description: Make the Cortex this session runs match the repo — check the repo, marketplace and cache copies, update the ones behind, verify the version moved. Triggers — "my change isn't showing up", "update the plugin", "why is it running the old version".
effort: low
metadata:
  capability: mechanical
---

# /update-plugin — make the running Cortex the one you edited

A plugin reaches a session through three copies:

```
repo VERSION  →  marketplace clone  →  installed cache  →  this session
(what you edit)  (what update pulls)   (what actually runs)
```

Nothing announces a mismatch. Every command is present, every skill loads, and the model follows
last week's instructions against this week's code. So a fix you just wrote appears not to work, and
the obvious conclusion — the fix is wrong — is the wrong one. People lose hours re-writing a correct
change.

**Suspect this before debugging a skill that "didn't take".**

## 1. Ask which copies disagree

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-plugin-check.mjs"
```

It prints all three stages and which are behind. Read the **installed cache** line: that is the one
deciding behaviour. The repo sitting ahead of both copies mid-release is normal and not a defect.

From an installed copy the three rows always agree, because the "repo" there is the cache. To ask
whether a newer Cortex is published, add `--remote`: it reads `VERSION` upstream over the network
and says so.

## 2. Update — both steps

Updating the marketplace alone does **not** move the installed plugin. That is the whole trap: the
marketplace is a git clone that pulls happily and changes nothing about what runs.

1. Update the marketplace — it is the git clone the installer reads from.
2. Update the **installed** plugin.
3. Have the user type this in the running session. It loads the new version there; a session started
   afterwards has it already ([plugin loading](https://code.claude.com/docs/en/plugins/loading)):

   ```
   /reload-plugins
   ```

Prefer the `/plugin` UI or `claude plugin` CLI over hand-editing anything under `~/.claude/plugins/`
— the registry there is the installer's bookkeeping, and a hand-edited entry disagrees with the
directory it names.

## 3. Verify it moved

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-plugin-check.mjs" --check
```

Exit 0 means the running copy matches the repo. **Do not skip this** — the failure being fixed is
precisely a change that looked applied and was not, so an update reported as done is the same
evidence you already had. If the number did not move, the update did not take; find out why rather
than repeating it.

## 4. Working on Cortex itself: load the checkout, not a copy

```bash
claude --plugin-dir <path to the checkout>
```

This loads the checkout as the plugin for one session, over an installed copy of the same name. For
every session, add the checkout as a marketplace by its path (`/plugin marketplace add <path>`) and
install from it. It has the published one's name, `cortex`, and only one marketplace can hold a name,
so remove that one first (`/plugin marketplace remove cortex`). Either way
no cache sits between you and the file: an edit is live after the same reload, with no version bump.

**The mirror is the older way**, for a checkout opened without the plugin. `.claude/skills/` is a
gitignored copy that exposes the rituals as slash commands in this checkout, and nothing keeps it
current.

```bash
bash "${CLAUDE_PLUGIN_ROOT}/tools/cortex-sync-skills.sh" --check   # report drift, change nothing
bash "${CLAUDE_PLUGIN_ROOT}/tools/cortex-sync-skills.sh"           # sync
```

Not a hand-rolled `cp -r`: that copies once and thereafter never refreshes a changed skill or removes
a deleted one, which is how the mirror drifted to 22 of 30 skills with 9 stale copies.

When the mirror is what runs, steps 1–3 do not apply, and `cortex-plugin-check.mjs` says so rather
than inventing a version.

## Gotchas

- **A synced mirror needs no restart.** Claude Code watches the project's `.claude/skills/` and picks
  up a changed `SKILL.md` within the session. An edit under `skills/` changes nothing there until
  the mirror is synced.
- **If the versions match and the skill still misbehaves, it is the skill.** That is the point of
  checking first — it converts "my change did nothing" from a guess into a fact. `/write-agent-docs`,
  in its `NEW-SKILL.md` step 5, is where a skill gets read back and tested.
- **The MCP server is a separate lifecycle.** `/mcp` shows whether it connected. A failed connection
  is not a version problem and updating the plugin will not fix it — read the server's error first.
- **Version numbers are never hand-edited**: `node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-version.mjs" --set <x.y.z>` stamps
  every site at once. Editing one by hand is how the three copies started disagreeing.
