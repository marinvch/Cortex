import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKED, RULES, rule, limit, protectedClaudePath } from "../claude-code.js";

// core/claude-code.js is only worth anything if every rule can be traced to a sentence on an
// official page. These pin the shape that makes that true; tools/test/claude-docs.test.sh pins the
// check that the sentences are still there, and the daily workflow runs it against the live docs.

test("every rule names its id, value, source, evidence and the date it was confirmed", () => {
  for (const r of RULES) {
    for (const field of ["id", "value", "source", "evidence", "checked"]) {
      assert.ok(r[field] !== undefined && r[field] !== "", `${r.id ?? "a rule"} is missing ${field}`);
    }
    assert.equal(typeof r.evidence, "string", `${r.id}: evidence is the page's sentence, a string`);
    assert.ok(r.evidence.length >= 20, `${r.id}: evidence is a sentence, not a keyword`);
  }
});

test("rule ids are unique, so a lookup cannot silently pick the wrong one", () => {
  const ids = RULES.map((r) => r.id);
  assert.deepEqual([...new Set(ids)], ids);
});

test("checked is a real date, the same for every rule until someone re-confirms one", () => {
  assert.match(CHECKED, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!Number.isNaN(Date.parse(CHECKED)));
  for (const r of RULES) assert.equal(r.checked, CHECKED, r.id);
});

test("every source is an official Anthropic page over https", () => {
  for (const r of RULES) {
    assert.match(
      r.source,
      /^https:\/\/(code\.claude\.com\/docs\/|platform\.claude\.com\/docs\/|(www\.)?anthropic\.com\/|docs\.claude\.com\/)/,
      r.id,
    );
  }
});

// The model rules are the ones a direct Messages API caller trips over — tools/server/cortex-cron.sh
// read `.content[0].text` with `max_tokens: 800` until these existed. Pinned so a consumer can look
// them up by id and a later edit cannot quietly drop one.
test("the model rules are present and sourced from the platform docs", () => {
  const ids = [
    "model.effort.default-medium",
    "model.thinking.counts-toward-max-tokens",
    "model.response.read-by-block-type",
    "model.response.refusal-stop-reason",
    "model.thinking.cannot-disable",
    "model.prompt.no-reasoning-in-response",
    "model.agentic.end-turn-is-a-report",
    "model.agentic.continuation-cap",
  ];
  for (const id of ids) {
    assert.match(rule(id).source, /^https:\/\/platform\.claude\.com\/docs\/en\/(build-with-claude|models)\//, id);
  }
  // A page written for one superseded model says nothing about the next one. Only the two rules no
  // newer page restates may still rest on the Opus 5.5 guide (#723, F36).
  const onOld = ids.filter((id) => /opus-5-5$/.test(rule(id).source));
  assert.deepEqual(onOld, ["model.agentic.end-turn-is-a-report", "model.agentic.continuation-cap"]);
  assert.equal(limit("model.effort.default-medium"), "medium");
  assert.equal(limit("model.agentic.continuation-cap"), 3);
});

// The loop's `checks` row and a team role's stamped `model:` rest on these
// (docs/specs/2026-12-04-delivery-loop-checks-design.md). Pinned by id, page and value.
test("the Stop, TaskCompleted and subagent model rules are present with their values", () => {
  const hooks = "https://code.claude.com/docs/en/hooks";
  for (const id of [
    "hook.stop.every-turn",
    "hook.stop.exit-2-continues",
    "hook.stop.block-cap",
    "hook.stop.active-flag",
    "hook.task-completed.fires-on",
    "hook.task-completed.exit-2",
  ]) {
    assert.equal(rule(id).source, hooks, id);
  }
  assert.equal(limit("hook.stop.block-cap"), 8);
  assert.equal(limit("hook.stop.exit-2-continues"), limit("hook.exit.blocking-code"));
  assert.equal(limit("hook.task-completed.exit-2"), limit("hook.exit.blocking-code"));
  assert.equal(limit("hook.stop.active-flag"), "stop_hook_active");
  assert.deepEqual(limit("hook.task-completed.fires-on"), ["TaskUpdate", "agent-team teammate"]);
  assert.equal(rule("subagent.model.values").source, "https://code.claude.com/docs/en/sub-agents");
  assert.deepEqual(limit("subagent.model.values"), ["sonnet", "opus", "haiku", "fable", "inherit"]);
});

// What Cortex says about the shim it writes and about mods rests on these. Pinned by id and page so
// a finding or a template note can cite them, and a later edit cannot quietly drop one.
test("the AGENTS.md and mods rules are present and sourced from their pages", () => {
  for (const id of [
    "agents-md.default-needs-no-claude-md",
    "agents-md.setting-loads-both",
    "agents-md.import-not-read-twice",
    "agents-md.min-version",
    "claude-md.prompt-audit",
    "claude-md.prompt-audit.min-version",
  ]) {
    assert.equal(rule(id).source, "https://code.claude.com/docs/en/memory", id);
  }
  assert.equal(limit("claude-md.prompt-audit"), "/doctor prompt-audit");
  assert.equal(limit("claude-md.prompt-audit.min-version"), "2.1.283");
  for (const id of [
    "mod.min-version",
    "mod.not-sandboxed",
    "mod.hooks-json.modules",
    "mod.module.extensions",
    "mod.guard.pretooluse-wins",
    "mod.guard.loads-when",
  ]) {
    assert.match(rule(id).source, /^https:\/\/code\.claude\.com\/docs\/en\/plugins\/mods\/(overview|reference|admin)$/, id);
  }
  assert.equal(limit("agents-md.setting-loads-both"), "claude-md-and-agents-md");
  assert.equal(limit("mod.hooks-json.modules"), "modules");
  assert.ok(limit("mod.module.extensions").includes(".tsx"));
});

// What the skills page says about a skill that loads and still does not work as written: frontmatter
// that is not read, a name that is reserved, a listing that drops descriptions, a body cut at
// compaction. No finding reads these yet. They are pinned so the daily check watches the sentences
// and a later edit cannot quietly drop one.
test("the skills page rules about loading, the listing and compaction are present", () => {
  for (const id of [
    "skill.frontmatter.first-line",
    "skill.metadata.must-be-map",
    "skill.name.reserved-namespace",
    "skill.frontmatter.portable-keys",
    "skill.listing.budget-fraction",
    "skill.compaction.kept-tokens",
    "skill.compaction.shared-budget-tokens",
    "skill.allowed-tools.ignores-workspace-trust",
  ]) {
    assert.equal(rule(id).source, "https://code.claude.com/docs/en/skills", id);
  }
  assert.equal(limit("skill.listing.budget-fraction"), 0.01);
  assert.equal(limit("skill.compaction.kept-tokens"), 5000);
  assert.equal(limit("skill.name.reserved-namespace"), "anthropic-skills");
  // Every portable key is a key Claude Code reads too, so a portable skill loads there unchanged.
  for (const k of limit("skill.frontmatter.portable-keys")) assert.ok(limit("skill.frontmatter.keys").includes(k), k);
});

// /setup-repo writes hooks into a committed .claude/settings.json and two fences that exit 2. What that
// file does for a teammate, and where a fence does not reach, is on these two pages. Pinned by id
// and page so prose can cite them and a later edit cannot quietly drop one.
test("the settings and permission rules are present and sourced from their pages", () => {
  for (const id of [
    "settings.strict-json",
    "settings.project.commit-to-share",
    "settings.trust.grants-wait",
    "settings.trust.deny-and-ask-apply-at-once",
    "settings.default-mode.not-from-project",
    "settings.reload.without-restart",
  ]) {
    assert.equal(rule(id).source, "https://code.claude.com/docs/en/settings", id);
  }
  for (const id of [
    "settings.local.tracked-is-repository-supplied",
    "permission.deny.any-level-wins",
    "permission.hook.does-not-bypass-rules",
    "permission.hook.exit-2-before-allow-rules",
    "permission.file-rules.tools",
    "permission.claudeignore.no-effect",
    "permission.path.single-slash-anchors-at-source",
    "permission.bash.compound-matches-each",
    "permission.trust.headless-no-dialog",
    "permission.trust.subagent-hooks-need-trust",
  ]) {
    assert.equal(rule(id).source, "https://code.claude.com/docs/en/permissions", id);
  }
  // The hook that blocks and the exit code that blocks are one number, stated on two pages.
  assert.equal(limit("permission.hook.exit-2-before-allow-rules"), limit("hook.exit.blocking-code"));
  assert.deepEqual(limit("permission.file-rules.tools"), ["Edit", "Read"]);
  assert.ok(limit("settings.trust.grants-wait").includes("permissions.allow"));
});

// Cortex ships as a plugin, and its own manifests are judged by these. The last assertions hold the
// repo to two of them, since a rule Cortex vendors and breaks is worse than one it never read.
test("the plugin and marketplace rules are present, and Cortex's own manifests keep them", async () => {
  const pages = {
    "plugins/manifest-reference": [
      "plugin.files.at-root", "plugin.manifest.unknown-top-level-stripped", "plugin.manifest.path-prefix",
      "plugin.manifest.path-inside-and-exists", "plugin.manifest.adds-to-default", "plugin.manifest.replaces-default",
      "plugin.name.reserved-prefixes", "plugin.version.pins",
    ],
    "plugins/loading": [
      "plugin.version.manifest-first", "plugin.update.same-version-keeps-copy", "plugin.auto-update.default",
      "plugin.cache.outside-files-not-copied", "plugin.path.forward-slashes",
    ],
    "plugins/components": [
      "plugin.claude-md.not-loaded", "plugin.agent.ignored-keys", "plugin.hooks.file", "plugin.hooks.fire-from-load",
    ],
    "plugins/marketplace-reference": [
      "marketplace.required-fields", "marketplace.entry.required-fields", "marketplace.unknown-key-ignored",
      "marketplace.entry.version-manifest-wins",
    ],
  };
  for (const [page, ids] of Object.entries(pages)) {
    for (const id of ids) assert.equal(rule(id).source, `https://code.claude.com/docs/en/${page}`, id);
  }
  // The components page lists every key the subagents page does, and one more.
  for (const k of limit("subagent.plugin.ignored-keys")) assert.ok(limit("plugin.agent.ignored-keys").includes(k), k);

  const { readFileSync } = await import("node:fs");
  const read = (p) => JSON.parse(readFileSync(new URL(`../../.claude-plugin/${p}`, import.meta.url), "utf8"));
  const market = read("marketplace.json");
  for (const k of limit("marketplace.required-fields")) assert.ok(k in market, `marketplace.json has ${k}`);
  for (const entry of market.plugins) {
    for (const k of limit("marketplace.entry.required-fields")) assert.ok(k in entry, `the ${entry.name} entry has ${k}`);
  }
  const name = read("plugin.json").name;
  for (const prefix of limit("plugin.name.reserved-prefixes")) assert.ok(!name.startsWith(prefix), `${name} does not start with ${prefix}`);
});

// Each of these is a sentence a Cortex template or ritual already relies on: when a scoped brief
// loads, what the managed reviewer does with REVIEW.md, and how the stamped team behaves as
// teammates and in worktrees.
test("the nested-brief, code review, team and worktree rules are present and sourced", () => {
  const pages = {
    memory: ["claude-md.nested.loads-on-touch", "agents-md.nested.loads-on-read"],
    "code-review-customize": [
      "review.review-md.location", "review.review-md.subdirectory",
      "review.claude-md.violation-is-a-finding",
    ],
    "code-review-pull-requests": ["review.check-run.neutral"],
    "code-review-local": ["review.local-command.reads-root-review-md"],
    "agent-teams": [
      "team.off-by-default", "team.definition.skills-not-applied", "team.one-per-session",
      "team.no-nested", "team.permissions.from-lead",
    ],
    worktrees: ["worktree.gitignore", "worktree.subagent.instructions-from-main"],
  };
  for (const [page, ids] of Object.entries(pages)) {
    for (const id of ids) assert.equal(rule(id).source, `https://code.claude.com/docs/en/${page}`, id);
  }
  // The worktree folder the page says to ignore is the one exception to the protected .claude path.
  assert.equal(limit("worktree.gitignore"), `${limit("permission.protected-path.claude-dir.worktrees")}/`);
});

test("a key-list rule carries the keys as an array of strings", () => {
  const lists = RULES.filter((r) => r.table === "frontmatter");
  assert.ok(lists.length >= 2, "the skill and subagent key lists are both here");
  for (const r of lists) {
    assert.ok(Array.isArray(r.value) && r.value.length > 0, r.id);
    assert.ok(r.value.every((k) => typeof k === "string" && k.length), r.id);
    assert.deepEqual([...new Set(r.value)], r.value, `${r.id} lists a key twice`);
  }
});

test("rule() fails loudly on an id that does not exist", () => {
  assert.throws(() => rule("skill.body.max-line"), /no rule "skill.body.max-line"/);
  assert.equal(limit("skill.body.max-lines"), 500);
});

test("the rules cannot be edited at runtime by a consumer", () => {
  assert.ok(Object.isFrozen(RULES));
  assert.ok(RULES.every((r) => Object.isFrozen(r)));
});

// An unattended /setup-repo writes .claude/agents/, .claude/hooks/ and .claude/settings.json, and Claude
// Code refuses every one of them in a `claude -p` run unless the mode lets them through. The chain
// of documented sentences that says so is pinned here, so a consumer that explains the refusal can
// cite them by id — and the path test is pinned against the one documented exception.
test("the protected-path rules an unattended install depends on are present and sourced", () => {
  for (const id of [
    "permission.protected-path.claude-dir",
    "permission.protected-path.bypass-allows",
    "permission.protected-path.allow-rules-do-not-apply",
    "permission.protected-path.auto-mode-classifier",
    "headless.permission.no-host-denied",
  ]) {
    assert.match(rule(id).source, /^https:\/\/code\.claude\.com\/docs\/en\/(permission-modes|headless)$/, id);
  }
  assert.equal(limit("permission.protected-path.claude-dir"), ".claude");
  assert.equal(limit("permission.protected-path.claude-dir.worktrees"), ".claude/worktrees");
});

test("protectedClaudePath answers for .claude/ and nothing that merely looks like it", () => {
  // .claude/agent-memory is an exception on the page only without --restricted, which Cortex cannot see.
  const yes = [".claude", ".claude/agent-memory/reviewer/notes.md", ".claude/worktrees-old/x", ".claude/settings.json", ".claude/agents/verifier.md", "./.claude/hooks/x.sh", ".claude\\skills\\a\\SKILL.md"];
  for (const p of yes) assert.equal(protectedClaudePath(p), true, p);
  const no = [".claude/worktrees", ".claude/worktrees/agent-1/AGENTS.md", "CLAUDE.md", ".claudeignore", "docs/.claude/x", "CLAUDE.md#Verifying your work"];
  for (const p of no) assert.equal(protectedClaudePath(p), false, p);
});

// Claude Ship (December 2026). A /ship or /steward watch does not start where a project hook could
// approve shell commands, and a skill named ship, ship-local or steward does not load where /ship
// is available. /setup-repo stamps PreToolUse hooks and /suggest-skills stamps skills into a user's
// repo, so both are checked against what Cortex actually ships, not only pinned by id.
test("the Claude Ship rules are sourced, and nothing Cortex stamps collides with /ship or blocks a watch", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const repo = (p) => new URL(`../../${p}`, import.meta.url);
  assert.equal(rule("review.approvals.stops-automatic-reviews").source, "https://code.claude.com/docs/en/approvals");
  assert.equal(limit("review.approvals.stops-automatic-reviews"), "claude/code_review");
  assert.equal(rule("ship.watch.no-project-hook-on-shell").source, "https://code.claude.com/docs/en/ship-command-troubleshooting");
  assert.equal(rule("skill.name.reserved-by-ship").source, "https://code.claude.com/docs/en/skills");
  assert.equal(rule("review.local-command.reads-root-review-md").source, "https://code.claude.com/docs/en/code-review-local");

  // Every PreToolUse matcher a template stamps: the merged settings block and each agent's frontmatter.
  const matchers = [];
  const blocks = readdirSync(repo("templates/loop")).filter((n) => /^settings\..*\.json$/.test(n));
  assert.ok(blocks.includes("settings.hooks.json"), "found the stamped settings blocks");
  for (const name of blocks) {
    const settings = JSON.parse(readFileSync(repo(`templates/loop/${name}`), "utf8"));
    for (const event of ["PreToolUse", "PermissionRequest"]) {
      for (const entry of settings.hooks?.[event] ?? []) matchers.push({ from: `${name} ${event}`, m: entry.matcher ?? "" });
    }
  }
  for (const name of readdirSync(repo("templates/team")).filter((n) => n.endsWith(".md"))) {
    const front = readFileSync(repo(`templates/team/${name}`), "utf8").split(/^---$/m)[1] ?? "";
    for (const line of front.matchAll(/^\s*-?\s*matcher:\s*["']?([^"'\n]*)["']?\s*$/gm)) matchers.push({ from: name, m: line[1] });
  }
  assert.ok(matchers.length >= 2, "found the stamped PreToolUse matchers");
  // One exception, and only one: the guards row's hook (#729) is a hook on both shell tools on purpose. It is never
  // stamped by default — only a separate yes adds `--hook` — and every place that offers it says a
  // watch will not start. If any of that goes, so does the exception.
  const guards = matchers.filter((x) => x.from.startsWith("settings.guards.json "));
  assert.deepEqual(guards.map((x) => x.m), ["Bash|PowerShell"], "the guards block holds one hook, on both shell tools");
  // Read as text: core/ may not import index/ (architecture.test.js). index/test/guards.test.mjs
  // runs the CLI and pins the behaviour — no hook is written without --hook.
  const loopSrc = readFileSync(repo("index/lib/loop.mjs"), "utf8").replace(/"\s*\+\s*"/g, "").replace(/\s+/g, " ");
  const guardsRow = loopSrc.slice(loopSrc.indexOf('id: "guards"'), loopSrc.indexOf('id: "intent"'));
  assert.match(guardsRow, /\/ship or \/steward watch does not start/, "the row's effect names the cost");
  assert.match(guardsRow, /unticked by default/, "the hook is its own yes/no, off unless picked");
  assert.match(guardsRow, /cortex-guards\.mjs" \. --write`/, "the row's command does not add the hook");
  const cli = readFileSync(repo("index/cortex-guards.mjs"), "utf8").replace(/"\s*\+\s*"/g, "").replace(/\s+/g, " ");
  assert.match(cli, /\/ship or \/steward watch from starting/, "the CLI says so wherever it offers the hook");
  assert.match(readFileSync(repo("index/lib/guards.mjs"), "utf8"), /export function mergeGuards\(text, \{ deny = BASE_DENY, hook = false, ask = \[\], extend = true \}/);
  for (const { from, m } of matchers.filter((x) => !guards.includes(x))) {
    const all = m === "" || m === "*";
    for (const tool of ["Bash", "PowerShell"]) {
      assert.ok(!all && !new RegExp(`^(?:${m})$`).test(tool), `${from}: matcher "${m}" reaches ${tool}, so a /ship watch would not start`);
    }
  }

  // No ritual and no /suggest-skills candidate takes a name /ship reserves.
  const reserved = limit("skill.name.reserved-by-ship");
  const names = readdirSync(repo("skills"));
  for (const m of readFileSync(repo("index/lib/skills.mjs"), "utf8").matchAll(/^\s+id: "([^"]+)"/gm)) names.push(m[1]);
  assert.ok(names.includes("merge-work") && names.includes("ship-it"), "read both name lists");
  for (const n of names) assert.ok(!reserved.includes(n), `${n} is a name /ship reserves`);
});
