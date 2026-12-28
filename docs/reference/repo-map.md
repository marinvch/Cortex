# The repo map and the command-line tools

`/repo-map` draws the index as one offline page. The same index answers the command-line tools
and the `graph` MCP tool listed here.

## See the repo, don't read about it

```
/repo-map
```

That is the whole command, in any repo where the plugin is installed. It is a skill rather than a
node line because `${CLAUDE_PLUGIN_ROOT}` is only set *inside* a skill — typed in your own terminal
it expands to nothing, and the real path underneath it is pinned to the installed version, so it
breaks on the next update. From a clone of this repo, `node index/cortex-view.mjs .` is the same
thing.

One self-contained page — no server, no CDN, no runtime. The data is inlined, so it works offline
and copies anywhere. Seven tabs:

- **Overview** — the state of the repo on one screen: whether the index is fresh, which profile is
  serving, how far team memory trails the code; files, import edges, test coverage, 30-day churn and
  findings by severity; the import graph as a slowly turning cloud (click a point to open the file);
  the next commands to run, one click to copy; and a timeline of memory entries and commits. A fact
  that could not be read says *not available* and why — never a zero.
- **Map** — every code file as a dot, grouped into one box per cluster across the full width, so a
  feature's files sit together. Box titles name each cluster's hub, the most-imported files are
  named, and tests never are. Imports inside a box are drawn lightly. Imports between two boxes
  are one line, thicker for more, with their count on it. Point at a file to light exactly its
  imports and importers, and click to keep them lit. The bar switches the grouping to areas or to
  import depth. The legend sits beside the Map and folds away; click a row to hide that box. A
  red ring means no test was found. Markdown and config stay out of the Map on purpose: they have
  no imports to draw, and on this repo 171 of them buried the 98 files that do.
- **Structure** — what an agent is handed: root `AGENTS.md`, the docs beside it, every code area
  with its scoped brief, busiest files and tests, and what Cortex generates. Missing pieces are
  drawn dashed, with the command that writes them.
- **Files** — every file with who imports it and what it imports, both clickable.
- **Areas** — the top-level shape, which areas already have a scoped brief, the clusters, and the
  graph report: the most-linked files, the imports between clusters that look least expected, one
  shortest loop per import cycle, and the clusters with no test found.
- **Gaps** — orphans, import cycles, and the busiest code with no test found, ranked by commits.
- **Next steps** — [the setup sequence](sequence.md#the-order-and-how-to-stop-guessing-at-it), with your repo's position marked.

It follows your OS theme, with a button to override it, and every word on it clears 7:1 contrast
at 13px or larger — computed in the tests, not tuned by eye.

Orphans are stated as questions, never as a delete list: import resolution is regex-based
(ADR 0004 — a plugin install runs no build, so the import graph needs no parser), which makes
dynamic imports invisible. Same for coverage — a file exercised only through a subprocess reads as untested, which
is the safe direction to be wrong in.

Run `/summarize-files` first and each file card also carries what that file *does*.

The indexer is deterministic and offline — it asks git what belongs to the repo, resolves imports,
finds hot spots from history. **From a clone of this repo** you can run the CLIs directly — inside a
skill, prefix each with `${CLAUDE_PLUGIN_ROOT}/`:

```bash
node index/cortex-next.mjs .       # where this repo is; writes nothing at all
node index/cortex-index.mjs .      # writes .cortex/index/index.json
node index/cortex-findings.mjs .   # writes .cortex/findings/<date>.md
node index/cortex-view.mjs .       # writes .cortex/view/repo.html and opens it
node index/cortex-graph.mjs .      # hubs, bridges between clusters, cycles, untested clusters; writes nothing
node index/cortex-enrich.mjs plan . # optional: plan the semantic enrichment pass
node index/cortex-routes.mjs . --workspace  # which back-end handler serves each front-end call
node index/cortex-contract.mjs .   # what this repo serves, calls and emits, as JSON; writes nothing without --out
node index/cortex-stamps.mjs .     # which files /setup-repo stamped are out of date; writes nothing
node index/cortex-section.mjs .    # whether CLAUDE.md's team section is an older release's text; writes nothing
node index/cortex-loop.mjs . --team architect,tester  # the team files, values and roster for those picks; writes nothing
node index/cortex-impact.mjs src/a.ts   # what depends on it, what was fixed in it before, and what usually changes with it
node index/cortex-impact.mjs src/a.ts --size  # one agent or the team for a task on these files, and why
node index/cortex-tiers.mjs . --since origin/main  # the risk tier of a change, and the AGENTS.md row that says so
node index/cortex-area-rules.mjs . # which scoped briefs Claude Code does not load by itself; --write adds a rule for each
node index/cortex-trace.mjs .      # acceptance criteria that no test names
node index/cortex-stale.mjs .      # specs and plans built on an intent that changed since
node index/cortex-impossible.mjs . # what an agent could not do, still open
node index/cortex-review-bench.mjs . # measure your AI review on planted violations; starts nothing without --run
node index/cortex-shared-plugin.mjs .  # on a team repo: what --write would add to .claude/settings.json
node index/cortex-guards.mjs .         # which deny rules --write would add to .claude/settings.json
node index/cortex-safe-to-run.mjs .    # the commands this repo defines, which --write would allow and list in CLAUDE.md
```

An agent can ask the import graph the same questions without a script. The `graph` MCP tool, in
repo mode, and `node mcp/cortex.js graph <op>` answer `stats`, `node`, `neighbors`, `cluster`,
`hubs`, `bridges` and `path` from the stored index, and `callers`, `callees` and `defines` with
the parser add-on below. The hubs and bridges are the ones
`cortex-graph.mjs --json` prints. Both refuse a missing or stale index and name the command that
rebuilds it.

## Which function calls which (optional add-on)

The import graph says which files depend on each other. To see which functions call which, install
the parser add-on once per machine:

```bash
node tools/cortex-parsers.mjs install   # downloads about 8.3 MB from registry.npmjs.org
node tools/cortex-parsers.mjs status    # what is installed, against index/parsers.lock.json
node tools/cortex-parsers.mjs remove    # deletes it again
```

It is optional, and nothing installs it for you. It fetches seven MIT-licensed npm packages pinned
in [`index/parsers.lock.json`](../../index/parsers.lock.json): the WebAssembly build of the tree-sitter
parser and its grammars for JavaScript, TypeScript and TSX, Python, Go, Java and Rust. Each tarball's sha512 is
checked against the lock before anything is unpacked, then each file's sha256, and the files go to
`~/.cortex/parsers/<lock digest>/`. Nothing lands in the plugin or in any repo, and no install
script runs. On a `work` profile, `npm: registry.npmjs.org` must be on the
[approved list](privacy.md#approved-destinations-on-work); `--registry <url>` fetches the same paths from your
company's mirror instead.

With the add-on, `cortex-index.mjs` also writes `index.symbols`: the functions, classes and methods
each file defines (`src/cart.ts#total`, `src/cart.ts#Cart.add`), and the calls between them. Each
call carries a confidence. **extracted** means it is stated in the code: the same file, or a name an
import binds. **inferred** means one candidate was found by name. **ambiguous** means several were,
and all are kept. Calls that resolve to nothing are counted by reason, not listed. Clusters then
weigh calls between files too, and `index.parser` names the parser that built the index. Without
the add-on the index is exactly what it was, with `parser: "regex"`. Parsed files are cached in
`.cortex/index/symbols/` by content, so an unchanged file is not parsed twice.

Three ways to ask about them:

```bash
node index/cortex-impact.mjs --symbol src/cart.ts#total   # who calls it, and which callers no test covers
node mcp/cortex.js graph callers src/cart.ts#total         # the same callers, through the graph tool
node mcp/cortex.js graph callees src/cart.ts#Cart.add      # what it calls
node mcp/cortex.js graph defines src/cart.ts               # what a file defines
```

The `graph` MCP tool has the same `callers`, `callees` and `defines` ops. The count of callers is
a floor of **extracted** calls; inferred and ambiguous ones are listed apart and not counted.
Without the add-on these refuse and print the install command, rather than answering "no callers".
