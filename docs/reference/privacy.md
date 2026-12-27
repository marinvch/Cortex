# Privacy

This repository is **data-free**: it holds the product and nothing else, because it is cloned,
forked and read by strangers. A vault (`context/`, `inbox/`, `daily/`, `notes/`, `projects/`,
`areas/`, `resources/`, `decisions/`, `archives/`) lives in **its own private repo** — move one out
with `tools/cortex-vault-extract.sh` — and the paths stay gitignored here as a backstop, not as the
boundary. **Archiving is not sanitizing.** The product's own history is its git log and
`CHANGELOG.md`.

On a team, what is shared is the target repo's context layer — `AGENTS.md`, `.cortex/memory/` —
committed with that code. `core/scrub.js` refuses any memory write carrying a credential. On a
`work` profile it also refuses personal data, and nothing is pushed or posted except to a
destination on your company's [approved list](#approved-destinations-on-work).

## What Cortex runs, sends and fetches

- **The indexer, findings, View and every `index/` script** read the repo on disk and write only
  under its `.cortex/` (the first index run also appends three lines to `.gitignore`). They make no
  network calls and install nothing — Cortex has no runtime dependencies. Five things there are
  meant to be committed: `.cortex/memory/`; `.cortex/stamps.json`, the record of which files
  Cortex stamped into the repo and from which release; `.cortex/edits.json`, the text Cortex added
  inside a file your team also writes, with hashes of the file before and after, so `cortex remove`
  can take it out (it holds Cortex's own lines, not yours, except a `CLAUDE.md` section Cortex
  replaced, whose earlier Cortex text it keeps, and an allow entry safe-to-run took out, which you
  may have written word for word; a file stamped with `--force` over yours is recorded by hash
  only); `.cortex/sections.json`, which `CLAUDE.md`
  sections your team edited and kept; and `.cortex/agents.json`, what you answered about the agents
  the repo already had. These scripts write outside `.cortex/`, and
  `/setup-repo` runs each only on what you confirmed:
  - `cortex-stamps.mjs stamp` writes one file you confirmed, from a template, and records it. It
    refuses to write over a file it did not record, or one edited since, unless you said to.
  - `cortex-stamps.mjs update` rewrites only a file Cortex stamped that nobody has touched since,
    and never when `.cortex/stamps.json` names a newer Cortex than the one running. That check
    compares the record with the plugin's own `VERSION` file; nothing is fetched to make it.
  - `cortex-shared-plugin.mjs --write` adds two entries to `.claude/settings.json`, creating the
    file if there is none, and leaves every other key as it was. It refuses a file that does not
    parse as JSON. `--auto-update`, a separate choice, also writes `"autoUpdate": true` on a
    `cortex` entry it adds, and never changes one already there. `--ref` adds a pin on the same terms.
  - `cortex-guards.mjs --write` adds deny rules to `permissions.deny` in `.claude/settings.json`,
    creating the file if there is none, and leaves every other key as it was. It refuses a file that
    does not parse as JSON, and writes nothing then. `--ask-mcp`, a separate choice, adds four rules to
    `permissions.ask` for GitHub MCP tools. `--hook`, a separate choice, first stamps
    `.claude/hooks/guard-irreversible.sh` and records it, then adds the PreToolUse hook that runs it.
    On a Windows machine with no Git Bash it refuses `--hook` and writes nothing.
  - `cortex-safe-to-run.mjs --write` adds a `### Safe to run` list to the end of the
    `## Verifying your work` section of `CLAUDE.md`, and the same commands to `permissions.allow`
    in `.claude/settings.json`, leaving every other line and key as they were. A command taken off
    the list later loses its own `Bash(<command>)` entry, and no other entry is removed. It refuses a settings
    file that does not parse, or a `CLAUDE.md` without that section, and writes nothing then.
    `--log`, a separate choice, also stamps `.claude/hooks/log-refusal.sh`, wires it as a
    PermissionDenied hook, and adds `.cortex/refusals.log` to `.gitignore`. That log stays on your
    machine: the hook writes the refused command and auto mode's reason into it, and nothing reads it
    but you.
  - `cortex-section.mjs --append CLAUDE.md --from <file>` adds a block to the end of a markdown
    file in the repo, in that file's own line endings, and changes nothing already in it.
  - `cortex-section.mjs --replace team` rewrites the `## Working as a team` section of `CLAUDE.md`,
    and only when it is an earlier release's text that nobody has changed. Every other line of the
    file stays as it was, and a section the team edited is never replaced.
- **Outside the repo, Cortex reads** its own files in `~/.cortex/` (the denylist, the approved
  destinations, the parser add-on), Claude Code's list of installed plugins, and git's `user.name`.
  `cortex-skill-usage.mjs`, which `/trim-agent-docs` runs when you ask which skills are used, reads
  Claude Code's session records under `~/.claude/projects` and takes only skill names and dates from
  them. It writes and sends nothing.
- **`node tools/cortex-parsers.mjs install` is the one Cortex command that downloads code**, and
  only when you run it. It fetches the parser packages pinned in `index/parsers.lock.json` from
  registry.npmjs.org (or the mirror you name), refuses any tarball whose sha512 differs from the
  lock, and writes only under `~/.cortex/parsers/`. On `work` the registry must be an approved
  destination. Indexing never fetches anything, with the add-on or without it.
  [ADR 0029](../adr/0029-code-parsers-are-an-add-on-the-user-installs.md).
- **Updates are Claude Code's, not Cortex's.** Cortex never checks for a newer release. With
  auto-update turned on, Claude Code fetches the marketplace itself; the manual update is the two
  `claude plugin` commands under [Keep it current](install.md#keep-it-current).
- **The MCP server** (`mcp/server.js`, started as `node ${CLAUDE_PLUGIN_ROOT}/mcp/server.js`) runs
  `git` and nothing else that reaches a network, and only against a **team-brain** repository the
  user set up with `/create-team` or `/join-team`: it clones that repository once, `git pull`s it
  before a catch-up and an `inbox`, and on a team `capture`, `ask` and `answer` commit and
  `git push` there. In a product repo the clone is `.cortex/team/<team>/`, and Cortex adds that
  directory to the repo's `.gitignore` before it clones. With no
  team brain connected it makes no network call at all. The one exception is a team that selected
  a tracker in `team.json`: then `ask`, `answer` and `inbox` also call that tracker's REST API —
  GitHub, the team's ServiceNow instance or its Jira site — with the credential from your
  environment, and never on the `lab` profile. The note passes the secret gate before it
  is written, and the `home`/`work` profile decides which captures may leave the machine.
- **On a `work` profile, every one of those calls goes only to an approved destination.** Each
  push, pull, clone and tracker request is checked first against `~/.cortex/allowed-destinations`
  (or the file in `CORTEX_DESTINATIONS`). See [Approved destinations](#approved-destinations-on-work).
- **On a server you run, `tools/server/cortex-cron.sh`** pulls the team brain, writes a daily
  digest or weekly audit, and pushes it. With `ANTHROPIC_API_KEY` set it also sends the day's
  changes to the Anthropic API for a summary. Both the changes and the digest pass
  `tools/cortex-scrub.mjs` first, and a finding stops the run with nothing sent or pushed. Without
  a key, or without the scrubber, it calls no API and writes a plain digest from git. On `work` it
  also checks the API URL and the brain's remote with `tools/cortex-destinations.mjs`: an
  unapproved API means a plain digest, and an unapproved remote means the digest is committed
  locally and not pushed (exit 4). Without the checker, a `work` or `lab` server sends nothing.
- **The rituals** are instructions Claude follows, and say before each step that touches the
  network — `gh` for pull requests, `git clone` of a public repo you name — so it runs only when
  you ask for it.
- **Stamped into your repo, not run by the plugin:** `/setup-repo` can write GitHub Actions workflows.
  `cortex-review.yml` clones this repository, or your fork when a source is set, at a pinned
  release tag inside your CI to review each PR, and refuses to run it unless its code matches the
  digest recorded when the file was stamped, so a moved tag cannot change what runs
  ([ADR 0028](../adr/0028-stamped-ci-verifies-cortex-by-content-digest.md)). If you set the repository variable
  `CORTEX_REVIEW_MONTHLY` it does the same once a month, over the whole repo; `agent-evals.yml`
  installs a pinned version of Claude Code from npm in your CI to run your eval cases. Both are
  files you read and commit. On a team's repo it can also add the
  `cortex` marketplace to `.claude/settings.json`. Then Claude Code, not Cortex, clones
  `github.com/marinvch/Cortex`, or your fork, on each teammate's machine once they trust the
  folder. The agent team is instructions too: agent files and
  a skill your own sessions follow. They run your repo's own commands. The one network step they
  name is the Project manager reading an issue with `gh issue view` when a task names one.
- **Through a proxy.** `git` follows `HTTPS_PROXY` and its own settings. The parser download and the tracker
  calls do not unless you set `NODE_USE_ENV_PROXY=1` on Node 24 or later; until then they connect directly,
  where your network allows it. If company traffic must go through a proxy, set it before you use either:
  [Behind a company proxy](install.md#behind-a-company-proxy). A proxy does not replace the approved list
  below, which is checked first.
- **No telemetry.** Nothing is sent to the author or to any service Cortex runs.

## The vault firewall

**One vault holds exactly one world** — `home`, `work` or `lab`, set with `CORTEX_PROFILE`. A `home`
vault stores personal projects and knowledge only — never employer or client names, day-job
tickets, colleagues, or internal architecture. Even role-level detail counts ("back-end at a
regional bank"): the aggregate is the leak. A `work` vault is the same rule from the other side.

Work knowledge a team shares belongs in the **work repo's own context layer**, which stays inside that
repo. Every ritual enforces this: `/quick-note` and `/daily-plan` refuse the write, `/audit-notes`
treats a breach as a critical finding, `/register-projects` skips repos under a work
directory.

**What code enforces on `home`, and what is still a floor.** Code refuses a published write —
`capture`, `remember`, `ask`, `answer`, a project file, a contract — whose text matches a line of
your **employer denylist**: a file outside every repository, `~/.cortex/employer-denylist` or the
path in `CORTEX_DENYLIST`, one `org:`, `domain:`, `owner:`, `ticket:` (a regex such as `EXC-\d+`)
or `pattern:` per line. The refusal names the line, never the text. With no file nothing is checked,
and `tools/cortex-preflight.mjs` says so. Code also refuses an employer-shaped link in a project
file. Anything you did not list — a client named in passing, a colleague, a work repo on a public
forge — passes the code, and only the rituals' judgment stops it.
[ADR 0026](../adr/0026-the-employer-firewall-checks-the-names-you-give-it.md).

**Personal data.** The same gate looks for email addresses, phone numbers, IBANs and card numbers
in anything it publishes. On `home` and `lab` it warns and writes; on `work` it refuses. Set
`CORTEX_PII` to `warn`, `refuse` or `off` to override the profile. Committed memory is append-only, so removing personal data later
means rewriting git history and replacing every clone: [`docs/erasure.md`](../erasure.md) has the
procedure, and `CORTEX_AUTHOR=<pseudonym>` keeps your real name out of memory paths.
[ADR 0027](../adr/0027-personal-data-in-committed-memory-is-warned-about-and-erasable.md).

Full rule: [`templates/vault-AGENTS.md`](../../templates/vault-AGENTS.md) — the manual a vault carries as
its own `AGENTS.md`.

## Approved destinations on work

A machine that never set a profile runs as `home`, and `home` may send to any destination. The list
below applies only once `CORTEX_PROFILE=work` is set, so every work machine has to set it.

On a `work` profile, company material leaves the machine only for a destination your company
approved. The list is a file outside every repository, so IT can deploy it:
`~/.cortex/allowed-destinations`, or the path in `CORTEX_DESTINATIONS`. One line per destination:

```
# approved by IT. git: a host, optionally with an owner or group; https: a tracker or an API
git: github.com/your-org
git: gitlab.your-org.internal
https: your-org.service-now.com
# GitHub issues, if the team syncs asks there, and cortex-cron's summary
https: api.github.com
https: api.anthropic.com
npm: registry.npmjs.org
```

- Every push, pull, clone and tracker request checks it first. A host matches exactly, never by
  suffix, and an owner matches whole path segments, so `github.com/your-org` does not approve
  `github.com/your-org-evil`.
- **No list means nothing is approved.** An existing work install stops pushing until the file
  exists; captures and asks are still committed locally, and the result says why they were not
  pushed. `node tools/cortex-destinations.mjs status` and `tools/cortex-preflight.mjs` say how to
  fix it.
- Paths on this machine and `localhost` are always allowed. `home` allows any destination, and
  `lab` sends nothing anywhere.
- `node tools/cortex-destinations.mjs check git <url>` tells you whether a remote would be allowed.

[ADR 0030](../adr/0030-on-a-work-profile-nothing-leaves-except-to-an-approved-destination.md).
