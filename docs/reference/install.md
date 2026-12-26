# Installing and updating Cortex

The three install commands are in the [README](../../README.md#install-as-a-claude-plugin). This page
is what comes after: keeping Cortex current, sharing it on a team, and installing it from a copy
your organisation hosts.

## Keep it current

Claude Code does not update Cortex for you unless you turn that on. Its plugin docs
([install.md](https://code.claude.com/docs/en/plugins/install.md), as fetched on 2026-09-28) list
where auto-update is "Off by default: every other marketplace, including the community marketplace,
third-party marketplaces, and local development marketplaces." Cortex's marketplace is one of
those. Turn it on once: **`/plugin` → Marketplaces → select `cortex` → Enable auto-update**.

To update by hand, run both, in this order. The first refreshes the marketplace's copy, the second
installs from it; the first alone leaves the old version installed.

```
claude plugin marketplace update cortex
claude plugin update cortex@cortex
```

A session already running keeps the version it loaded and says *Run /reload-plugins to apply* — run
`/reload-plugins` or start a new session. `claude plugin list` shows the version you now have.

On a team this is not housekeeping. The loop files `/setup-repo` stamps are shared through
`.cortex/stamps.json`, and the plugin is per machine. When that record was written by a newer Cortex
than yours, `/setup-repo`, `/resume-work` and `cortex-stamps.mjs` say so with these two commands, and
an older plugin refuses to rewrite any file a newer one stamped — it would put its own older
template back.

On a team's repo — your profile is `work`, or `/join-team` connected it to a team brain — `/setup-repo`
also offers to add Cortex to the repo's committed `.claude/settings.json`: the `cortex` marketplace
under `extraKnownMarketplaces` and `cortex@cortex` under `enabledPlugins`. It merges the two entries
in and changes nothing else. Once a teammate trusts the folder, Claude Code registers the marketplace
for them. It does not install the plugin: the docs still have each teammate run
`claude plugin install cortex@cortex --scope project` once.

Auto-update for the whole team is asked separately and is off unless you pick it
(`cortex-shared-plugin.mjs . --write --auto-update`). It writes `"autoUpdate": true` on the
committed `cortex` entry. The settings reference documents that key as "an optional `autoUpdate`
Boolean", and says it makes "Claude Code refresh that marketplace and update its installed plugins in
the background after startup". So every teammate's Claude Code pulls new Cortex releases on its own.
Whether a marketplace auto-updates "follows the first of these that is set", and an `autoUpdate` in
a settings file is first ([plugins/loading](https://code.claude.com/docs/en/plugins/loading.md)).
So the committed value comes before each teammate's own `/plugin` toggle. Cortex writes the key only
on a `cortex` entry it is adding. An entry already in the file keeps its `autoUpdate`, whether it is
`true`, `false` or unset, and the script's output says so.

### Pin a version for the team

By default the entry follows the source's default branch. `--ref` pins a new entry to a branch, a tag
or a full commit SHA:

```bash
node index/cortex-shared-plugin.mjs . --write --ref <branch|tag|commit SHA>
```

It writes the documented `ref` on the marketplace source, and since the plugin lives in the same
repository, that pins the plugin too. A tag can be moved and a commit cannot. A commit pin needs Claude
Code 2.1.324 or later on every machine, and is refused together with `--auto-update`, which would have
nothing to follow. An entry already in the file keeps its `ref`; edit the file to move it.
[For administrators](administrators.md) has the same pin in managed settings, for a whole organisation.

## Running from your organisation's fork

Many organisations allow plugins only from a repository they host and review. Fork or mirror
Cortex into your organisation, then tell Cortex where it comes from. The source is a GitHub
`owner/repo`, a git URL (`https://`, `ssh://` or `git@host:path`), or an absolute path to a local
marketplace. Cortex refuses a URL carrying a password or a token.

- **For a team:** `/create-team --source acme/cortex` writes it to `team.json` in the team-brain.
  Every `/join-team` copies it into that repo's `.cortex/connector.json`, so members pass no flag.
- **For one machine or one run:** set `CORTEX_SOURCE=acme/cortex`, or pass
  `cortex-shared-plugin.mjs . --write --source acme/cortex`.

The order is `--source`, then `CORTEX_SOURCE`, then the connector, then `marinvch/Cortex`. With
none set, everything Cortex writes is what it always was. The source decides two things. The
`cortex` entry `/setup-repo` adds to `.claude/settings.json` points at your fork. A stamped
`cortex-review.yml` clones your fork at the release tag that stamped it, and `.cortex/stamps.json`
records that URL. A `cortex` entry already in the file is left as it is, whichever source it names.
A local path cannot be cloned by a CI runner, so on a directory source `/setup-repo` does not stamp the
workflow.

To take an upstream release, bring its tag into the fork. The CI clone needs the tag, and the
marketplace reads your default branch:

```bash
git remote add upstream https://github.com/marinvch/Cortex.git   # once
git fetch upstream --tags
git merge vX.Y.Z                     # the release tag, after your review
git push origin HEAD vX.Y.Z
```

`autoUpdate` follows the fork, not upstream. Teammates get a release when you push it, never
before. The stamp record's "older plugin" check compares against the `VERSION` of the plugin that
is running, which is your fork's.

### A private copy

GitHub keeps a fork of a public repository public, so a fork cannot be the private copy an
organisation or a homelab usually wants. Make a private repository instead, push Cortex into it,
and keep Cortex as a second remote named `upstream`:

```bash
git clone https://github.com/marinvch/Cortex.git cortex
cd cortex
git remote rename origin upstream
git remote add origin <the URL of your empty private repository>
git push origin master --tags
```

From there it is the same as a fork. Set the source to the private repository, as above, and take
each upstream release with the four commands above. The `git remote add upstream` line is already
done.

Two things differ from a public source:

- Everyone who installs the plugin from it needs read access to the private repository.
- A stamped `cortex-review.yml` fetches Cortex with a plain `git clone` of the source URL, and
  passes no credential. A CI runner that cannot read the private repository fails at that step, so
  give the runner read access to it, or leave the workflow out.
