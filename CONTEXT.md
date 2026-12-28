# Domain glossary

The words Cortex uses about itself. Several of these are ordinary English elsewhere and mean
something narrow here — that narrowness is the point.

## Index

The **deterministic** structural map of a repository: files, languages, resolved imports, layers,
test flags, git hot spots. Built by `index/` with no LLM and no network, so the same tree always
produces the same output. Lives at `.cortex/index/index.json` and is the source of truth for
structure.

_Avoid_: "graph" (suggests the semantic knowledge graph that `/understand` builds, which this is
not), "scan" (that is the act, not the artifact).

## Enrichment

The **optional** prose layer on top of the index — summaries, roles, tags — produced by a model.
Lives beside the index at `enriched.json` and is strictly additive: it never edits `index.json`,
and its absence degrades Cortex to deterministic behaviour rather than breaking it.

_Avoid_: "analysis" (too broad — indexing is analysis too).

## Findings

The single ranked markdown report at `.cortex/findings/<date>.md`. **Proposals only.** The module
that produces findings has no authority to modify a repository.

_Avoid_: "issues" (implies a tracker), "problems" (some findings are opportunities), "audit"
(that is `/audit-notes`, a different vault ritual).

## Memory

`<repo>/.cortex/memory/` — **committed**, append-only, one file per author per day:
`<date>/<author>.md`. What a team and its agents know about the codebase, travelling with the code,
synced by git and nothing else.

An **author** is a slug (`a-z`, `0-9`, `-`) of `CORTEX_AUTHOR`, or of git `user.name` when that is
not set. Never an email address. A **day file**, `<date>.md`, holds every author's entries for a
day and names none of them. It is what Cortex wrote before 2.41.48 and what it still writes when
there is no usable name. Both layouts are read, a day file is never moved, and one date can hold
both. [ADR 0002](docs/adr/0002-committed-repo-memory.md), amended 2026-10-09.

_Avoid_: "the vault" (that is the personal second brain, now a separate repo), "cache" (memory is
authored, not derived, and is never regenerated).

## The gate

`core/gate.js`. The check every write makes before content is committed, pushed, or otherwise
leaves this machine. It **refuses** rather than sanitises, because silently rewriting someone's note
is a worse failure than declining it with a reason. Three checks in one call: a credential
(`core/scrub.js`, always), a match against the person's **employer denylist** on a `home` profile
(`core/denylist.js`), and **personal data** — refused or only warned about by `CORTEX_PII`, or by
the profile when it is unset (refused on `work`).

Two callers apply it, and the pair is the guarantee: `core/memory.js` covers every caller of
`append()`, and `mcp/server.js` covers every tool whose declaration says it publishes. This entry
used to read "anything entering memory", which is how the hole stayed invisible — `capture` pushed a
note to a shared remote without ever entering memory, so the sentence stayed true while the
guarantee it implied was not. A definition wider than its callers is a claim, not a gate.

_Avoid_: "filter", "sanitiser" — both imply the content is modified and let through.

## Approved destination

A host, optionally with a path prefix, that a company has approved for its material on a `work`
profile: a line `git: github.com/your-org` or `https: your-org.service-now.com` in
`~/.cortex/allowed-destinations` (or `CORTEX_DESTINATIONS`), a file outside every repository.
`core/destinations.js` `assertDestination` checks every push, pull, clone and tracker request
against it before the call is made. The host matches exactly and a prefix by whole segments; a
path on this machine and a loopback host are always allowed. No list on `work` means nothing is
approved. [ADR 0030](docs/adr/0030-on-a-work-profile-nothing-leaves-except-to-an-approved-destination.md).

The gate asks what a write holds; this asks where it goes. They are separate checks.

_Avoid_: "allowlist" for the employer denylist (that is the opposite list, for `home`), "trusted
host" (trust is not what was decided; approval is).

## Brief

A scoped `AGENTS.md` inside a directory, holding what the root cannot: that area's invariants and
gotchas. Reached through the routing table, read only when work happens there.

_Avoid_: "docs" (a brief is instructions to an agent, not documentation for a human), "context
file" (ambiguous — `CONTEXT.md` is a different thing).

## Routing table

The table in the root `AGENTS.md` mapping *where you are working* to *which brief to read*. It is
prose an agent follows — there is no resolver, no hook, no engine.

## Ritual

A `skills/<name>/SKILL.md`. The markdown **is** the implementation; there is no engine executing
it. Exposed as a `/slash` command, and equally usable by naming it to any AI tool.

_Avoid_: "script" (rituals are prose; `tools/*.sh` are scripts), "command" (that is how it is
invoked, not what it is).

## Repo mode / vault mode

Which world the MCP server is serving, decided by the root it is given. A `.cortex/` directory
means **repo mode** (`recall`, `remember`, `recall_memory`); anything else means **vault mode**
(the personal-brain tools). Detected, never configured.

## Project file

`projects/<slug>.md` at the top of a team-brain: flat frontmatter naming one project's repo, its
outside links and the projects it relates to, then free prose. **Its links are shown and never
fetched.** Written by `/join-team`, parsed and validated by `core/project-file.js`, and refused on a
`home` profile when a link is employer-shaped.

The same filename exists in a personal vault and is a different thing: a **project stub**, written
by `/register-projects`, which carries a path on one machine. A stub is never part of a workspace. The
folder `projects/<slug>/` beside a project file is that project's captured notes, not the file.

_Avoid_: "project stub" for this (that is the vault's), "manifest" or "registry entry" (there is no
registry, only the files), "connector" (that is `.cortex/connector.json` in the product repo, which
names the project and holds no link).

## Workspace

The set of project files in one team-brain. **Not a store, a database or a directory**: adding a
project is adding a file, and removing one is deleting it.
[ADR 0024](docs/adr/0024-a-workspace-is-project-files.md).

The word had an earlier, narrower use that still shows in a flag. The route map called a directory
of repo checkouts a workspace, and `cortex-routes.mjs --workspace` takes such a directory. That
directory is **the checkouts**: how one machine reaches the workspace's projects, different for
every developer. Where there is no team-brain, the checkouts stand in for the workspace. A single
repo with no team-brain is a workspace of one and is rendered as a repo.

The project file is built: `cortex team add` writes it, `list_projects` lists it and
`cortex project remove` deletes it (roadmap step 3.1). The page that shows a workspace is ahead of
the code: steps 3.2 and 3.3 build to this entry, and it is the definition they are held to.

_Avoid_: "workspace" for a JS monorepo's packages (say "workspace package", as
`index/lib/resolvers.mjs` does) or for Claude Code's folder trust; "portfolio", "registry".

## Job

What a team member does all day: `developer`, `architect`, `lead`, `pm`, `qa`, `po` (product owner)
or `ba` (business analyst). Recorded once per
member as `job` in the team-brain's `team.json`; `core/job.js` holds the seven words and the rituals
each is offered first. **It decides what is offered, never what is allowed**, and it is not a
fourth switch beside mode, audience and profile. No job means `developer`.

The design calls this a person's "role", and the word is taken twice already: a **role** in the
roster is what an ask is addressed to (`backend`, `gateway`), and a member holds any number of
them; a role in the agent team is one of the subagents `/setup-repo` writes.

_Avoid_: "role" for this, "permission", "persona".

## Role pack

One job's share of Cortex for someone who does not run Claude Code: the skills `JOB_SKILLS` offers
that job and that pass the portable test, in the Agent Skills format, plus the MCP entry for their
assistant. Built by `tools/cortex-pack.mjs` from `skills/`, **generated and never committed**, and
attached to each release as `cortex-pack-<job>-<version>.zip`. **Portable** is defined in
[`tools/AGENTS.md`](tools/AGENTS.md#a-pack-skill-is-portable): nothing Claude Code provides, no
Cortex script to run. A skill that is not portable is named in the pack's README, never dropped
without a word.

The name keeps the design's word "role" because people search for it. Inside it, the person's
job decides the contents.

_Avoid_: "plugin" (that is the Claude Code install, one for every job), "bundle" (the Core plugin
tier `/connect-mcp` installs), "export".

## Layer

Two unrelated meanings — keep them apart:
1. **Index layer** — a group of files sharing a top-level directory, inferred from structure.
2. **Code layer** — `core/` ← `index/` + `mcp/`, the dependency rule enforced by
   `core/test/architecture.test.js`.

Say "index layer" or "code layer" when it is not obvious which. In the code and the viewer an index
layer is called an **area**.

## Cluster

A group of files that import each other more than they import the rest of the repo, found in the
import graph by the Leiden method (`index/lib/clusters.mjs`). It is stored as `index.clusters`,
and each file carries its `cluster` id (`c1` is the largest) or `null`. Named by its **hub**, the
member with the most import links.

Not an **area**. An area is a folder, read off the tree. A cluster is a feature, read off the
imports, and it can span several areas, or split one area into several clusters. A brief is
written for an area, because a brief lives in a folder. A cluster shows which files change together.

_Avoid_: "community" (the graph-theory word, fine inside `clusters.mjs` and nowhere a user reads),
"module" (that word is for code shape, see [[codebase-design]]), "area" for a cluster.

## Hub

A file with many import links, counting each neighbour once. Two uses of the word, both about
links: a **cluster's hub** names the cluster (its best-connected member), and the **hubs** of the
graph report (`core/graph.js`, printed by `index/cortex-graph.mjs` and returned by the `graph`
MCP tool) are the ten best-connected files in the repo, with
tests, fixtures, test helpers and vendored files left out. A link count is a floor, because a
dynamic import is invisible to the index.

## Bridge

An import from one cluster into another, in the graph report. Bridges are scored so the least
expected come first: crossing areas counts most, and an import of a file many clusters share, or a
re-export, counts less. A bridge is a link worth a look, never a defect.

_Avoid_: "coupling" for one bridge (a bridge is one import; coupling is a judgement about many).

## Symbol

A function, class or method a file defines, read by the optional parser add-on
(`index/lib/symbols.mjs`, ADR 0029). Its id is `path#name`, or `path#Class.method` for a method. The
index keeps symbols and the calls between them in `index.symbols`, apart from `files`, and only
when the add-on is installed: `index.parser` says `regex` without it.

_Avoid_: "node" (the graph tool's word for a file), "entity", "function" for a class or method.

## Confidence

How sure Cortex is of one link. **extracted**: stated in the source, as an import, or a call to a
definition in the same file or to a name an import binds. **inferred**: matched by name to the one
candidate found, or reached through a class's stated base. **ambiguous**: several candidates, all
kept, each weighing half when clusters are built. Import edges are all extracted. A count built on
inferred or ambiguous links says so, because it is no longer a floor.

_Avoid_: "certainty" or a score; there are three values and nothing between them.

A **story link** uses the first two words for its own evidence: a ticket key written in a commit
message is extracted, and a key found only in a branch name is inferred.

## Story

An epic or a story in the team's tracker, mirrored into the team-brain as `stories/<key>.md` by the
tracker sync when the team turns it on for that tracker (`mcp/lib/stories.js`). It holds the key,
title, status (`open`, `active` or `done`, whatever the tracker calls them), epic, assignee and a
link. Never the description. The key is a Jira-style `ABC-123`, a ServiceNow `STRY0010001`, or a
GitHub `owner/repo#45` (`core/story-key.js`).

## Story link

What one repo publishes about which code each ticket key touched: key, then commits, then files,
each file with its cluster, whether it is a hub and whether a test covers it. Extracted by
`index/cortex-stories.mjs`, published as `projects/<slug>/stories.json` by `cortex stories publish`,
and read by the `graph` tool's `story`, `stories-for` and `risk` ops. **A story's code is a floor**:
a commit that names no key is invisible to it.

_Avoid_: "traceability" (it promises the whole chain), "ticket" for a mirrored story (a ticket is
anything in a tracker; a story is what the mirror holds).

## Risk tier

1, 2 or 3, set by the team per path in the `## Risk tiers` table of a repo's root `AGENTS.md`. A change has
the highest tier it touches, and a path in no row is tier 1. It says **who should review** a change, in
`REVIEW.md` § *Who reviews*. It never changes an exit code and is never inferred by a model.

_Avoid_: "severity" (that is a finding's), "critical area" (a directory that deserves a scoped brief).

## Criterion ID

`AC-<slug>-<n>`: the name an acceptance criterion keeps from the plan or spec to the test that proves it.
Never renumbered, never reused.

## Cross-repository map

The committed file `cross-repo-map.json`: which screen reaches which API call, and which service and handler
serves it, over several repositories. Generated by `tools/cortex-cross-map.mjs` and changed by pull request.
Not the **route map**, which `index/cortex-routes.mjs` prints for the checkouts on one machine and never stores.

## Recorded failure

A task the agent team could not finish, kept in `.cortex/impossible/` after the developer's yes: the
criteria, the red test, what was tried, the model and a diagnosis. **Open** until a later run passes.

_Avoid_: "bug" (the code may be fine; the agent could not do the task).

---

## Related

- [[codebase-design]] — the vocabulary for how code is *shaped*: module, interface, depth, seam,
  adapter. This file names the domain; that one names the structure.
- [[vault-architecture]] — the four layers the knowledge half is built from.
- [[operating-principles]] — Notice → Decide → Build, which decides what gets built at all.

Until 2026-08-24 this file had no wikilink in or out, so it was an island in `cortex.html` — the
glossary every other document leans on, reachable only by someone who already knew it was there.

## Notes

- Terms only. Decisions go in `docs/adr/`.
- When the code and this file disagree, one of them is a bug. Say which.
