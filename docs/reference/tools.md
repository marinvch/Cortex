# Scripts

Every script in `tools/`, and the rule for what is listed. `tools/README.md` has the usage detail.

## Tools (`tools/`)

Every script here runs on a stock machine — no `npm install`,
no lockfile, no runtime dependency at all ([ADR 0004](../adr/0004-no-runtime-dependencies.md)).
That is the promise; "all bash" was the old shorthand for it, and it stopped being true the moment
`core/` and `index/` shipped.

**What is listed:** every script in `tools/` that a person, a ritual or cron runs directly. A file
that is only sourced by other scripts is a library, not a tool, and its name starts with `_`. `_cortex-lib.sh` holds the slug
rule, the clock, `knowledge_files()` and the root guard for `cortex.sh`, `cortex-rm.sh`,
`cortex-scan-projects.sh` and `cortex-sync-skills.sh`. `tools/test/` is the test harness, run through `bash tools/test/run.sh`.
`tools/test/tools-table.test.sh` fails when a script is missing from this table or a row names
none.

| Script | Does |
|---|---|
| `cortex-init.sh` | Install a codebase brain into any repo, with no Node and no clone needed |
| `cortex.sh` | Build/open `cortex.html` — the vault viewer |
| `cortex-rm.sh` | Remove a note safely (archive + de-link + refresh) |
| `cortex-scan-projects.sh` | Register your local git repos into the vault's `projects/`, metadata only |
| `cortex-sync-skills.sh` | Mirror `skills/` into `.claude/skills/`; `--check` reports drift |
| `cortex-vault-extract.sh` | Lift the personal-vault half out into its own repo; a dry run unless `--apply`. Deprecated, removed in 4.0.0 |
| `cortex-capability.mjs` | What each ritual needs from the setup running it |
| `cortex-frontmatter.mjs` | Is every ritual's frontmatter readable by a router; `--check` fails on the first bad line, strictly |
| `cortex-version.mjs` | `--set X.Y.Z` — stamp the version at all seven sites, refuse without a changelog entry |
| `cortex-release-notes.mjs` | `X.Y.Z` — that version's section of the changelog, for a release's notes; exit 1 if the section cannot be bounded exactly |
| `cortex-release-plan.mjs` | `--before <sha>` — what one push to master releases: nothing, a tag that already exists, or a new release and whether it takes Latest. The release workflow acts on it; it creates nothing itself |
| `cortex-preflight.mjs` | Root, profile, employer denylist and index freshness — what every ritual asks before it writes |
| `cortex-scrub.mjs` | The publish gate for shell scripts: credentials, the employer denylist on `home`, personal data; `--check` exits 2 on a refusal and names only kinds |
| `cortex-destinations.mjs` | Where this install may send things: `status` shows the profile and the approved-destinations list, `check <git\|https\|npm> <url>` exits 2 when the destination is refused |
| `cortex-parsers.mjs` | The optional parser add-on: `install` fetches the packages pinned in `index/parsers.lock.json` and checks their integrity, `status` compares what is installed with the lock, `remove` deletes it; exit 2 on a refused download |
| `cortex-setup.mjs` | `--agents copilot,gemini,codex` — register the Cortex MCP server in each agent's own config, project scope where it can be committed; a dry run unless `--write` |
| `cortex-plugin-build.mjs` | `--out DIR` — assemble the plugin an install needs, without tests, evals and history: under 512 files, none of 256 KiB, every path it names present. `--check` and `--list` write nothing |
| `cortex-pack.mjs` | `<job>` or `--all` — build the role pack for a job: its skills that work outside Claude Code, as folders and zips, plus the MCP config. Generated, never committed; each release attaches them. `--list` and `--check` write nothing |
| `cortex-plugin-check.mjs` | Which Cortex this session is actually running, and whether it is the one you edited |
| `cortex-skill-graph.mjs` | Which ritual reaches which; `--check` fails on one stranded in both directions |
| `cortex-skill-links.mjs` | Whether every link from a ritual to a file or a heading resolves; `--check` fails on a dead one |
| `cortex-skill-usage.mjs` | Which rituals your sessions have actually reached |
| `cortex-cross-map.mjs` | The map across repositories: `build <dir>` prints it from checkouts, `refresh` clones the ones in `fleet.json` and opens one pull request when an edge changed, `ask "<endpoint>"` answers from it |
| `cortex-placeholders.mjs` | Did a file Cortex stamped keep a placeholder from its template; exit 1 if so |
| `cortex-claude-docs.mjs` | Are the Claude Code rules Cortex ships still stated on Anthropic's pages, and has Anthropic published a page Cortex has not seen (the Claude Code docs, the blog, and the watched sections of the platform and claude.com docs); `--check` exits 1 on a stale rule, 3 on a new page |
| `cortex-site-facts.mjs` | The facts the public site states, read from source; `--check` names each one that drifted |
| `cortex-site-demo.mjs` | What a `/setup-repo` run prints on a new repo, a working project and a team's repo, captured for the site's walkthrough |
| `server/server-setup.sh` | Set up a team brain: the bare repo on a server, a clone on each machine, the cron lines |
| `server/cortex-cron.sh` | Run by cron on the server: pull the team brain, write a daily digest or weekly audit, push it |

Node also runs the codebase half (`core/`, `index/`), the optional MCP brain (`mcp/`), and the
prompt-gate hook in `.claude/hooks/`.
