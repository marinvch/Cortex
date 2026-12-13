import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => JSON.parse(readFileSync(join(REPO_ROOT, p), "utf8"));

/**
 * A SKILL.md's top-level keys and its `metadata:` map, as `{ top, metadata }`. Only enough to read a
 * key back: judging the frontmatter is tools/cortex-frontmatter.mjs's job, run below, and core/ may
 * not import it (architecture.test.js). A key outside the frontmatter is not read at all.
 */
function frontmatterOf(src) {
  const lines = src.split(/\r?\n/);
  const top = {};
  const metadata = {};
  if (lines[0] !== "---") return { top, metadata };
  let inMeta = false;
  for (let i = 1; i < lines.length && lines[i] !== "---"; i++) {
    const m = lines[i].match(/^(\s*)([A-Za-z0-9_-]+):\s*(.*?)\s*$/);
    if (!m) continue;
    if (!m[1]) {
      inMeta = m[2] === "metadata";
      if (!inMeta) top[m[2]] = m[3];
    } else if (inMeta) {
      metadata[m[2]] = m[3];
    }
  }
  return { top, metadata };
}

// "Installable as a plugin" is the headline claim of v2.0.0, and a plugin fails to install for
// dull structural reasons: a manifest in the wrong place, a skill with no frontmatter, an
// mcpServers entry pointing at a file that was moved. None of that shows up in a unit test of
// application logic, so it gets its own.

test("the plugin manifests are where Claude Code looks for them", () => {
  assert.ok(existsSync(join(REPO_ROOT, ".claude-plugin", "plugin.json")));
  assert.ok(existsSync(join(REPO_ROOT, ".claude-plugin", "marketplace.json")));
});

test("plugin.json declares a name, a version and a description", () => {
  const p = read(".claude-plugin/plugin.json");
  assert.equal(p.name, "cortex");
  assert.match(p.version, /^\d+\.\d+\.\d+$/);
  assert.ok(p.description && p.description.length > 20, "a description is what users see when choosing");
});

test("the marketplace offers the plugin from a source that exists", () => {
  const m = read(".claude-plugin/marketplace.json");
  assert.ok(Array.isArray(m.plugins) && m.plugins.length, "marketplace.json must list plugins");
  const cortex = m.plugins.find((p) => p.name === "cortex");
  assert.ok(cortex, "the marketplace must offer 'cortex' — /plugin install cortex resolves by name");
  assert.equal(cortex.source, "./", "the plugin lives at the repo root");
  assert.ok(m.owner?.name, "an owner is shown in the install dialog");
});

test("every mcpServers entry points at a file that exists", () => {
  const p = read(".claude-plugin/plugin.json");
  for (const [name, server] of Object.entries(p.mcpServers ?? {})) {
    const args = server.args ?? [];
    const scriptArg = args.find((a) => a.includes("${CLAUDE_PLUGIN_ROOT}"));
    assert.ok(scriptArg, `${name}: expected an arg rooted at \${CLAUDE_PLUGIN_ROOT}`);
    // ${CLAUDE_PLUGIN_ROOT} resolves to this repo once installed.
    const rel = scriptArg.replace("${CLAUDE_PLUGIN_ROOT}/", "");
    assert.ok(
      existsSync(join(REPO_ROOT, rel)),
      `${name}: points at '${rel}', which does not exist — a moved file breaks the server silently`,
    );
  }
});

test("the plugin's server is given its root as CORTEX_ROOT, and only by that name", () => {
  // CORTEX_ROOT wins over AI_OS_ROOT (core/paths.js). A manifest that set the older name alone
  // would lose to a CORTEX_ROOT in the user's own environment — the vault path the README tells
  // them to set — and the repo's server would open the vault and offer `capture` inside a product
  // repository. Setting both would have the manifest carry the old name for no reader.
  const p = read(".claude-plugin/plugin.json");
  const servers = Object.entries(p.mcpServers ?? {});
  assert.ok(servers.length > 0, "the plugin declares a server");
  for (const [name, server] of servers) {
    assert.equal(server.env?.CORTEX_ROOT, "${CLAUDE_PROJECT_DIR}/.cortex", `${name}: the root is the project's .cortex/`);
    assert.equal("AI_OS_ROOT" in (server.env ?? {}), false, `${name}: the older name is read, never written`);
  }
});

// Run, not imported: core/ — tests included — may not reach outside core/ (architecture.test.js),
// and the validator is not kernel code. It is the one strict frontmatter reader; this test used to
// carry a second, looser regex that read a block-scalar description as present and long enough.
test("every skill has frontmatter a router can read (tools/cortex-frontmatter.mjs)", () => {
  const skillsDir = join(REPO_ROOT, "skills");
  const names = readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory());
  assert.ok(names.length > 10, "expected the ritual set to be present");

  const r = spawnSync(process.execPath, [join(REPO_ROOT, "tools", "cortex-frontmatter.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

// Every model-invocable description is loaded into every session, beside every other plugin's, and
// Claude Code drops descriptions once the whole listing passes its budget, 1% of the model's context
// window (`skill.listing.budget-fraction`), starting with the skills invoked least. In a
// session with several plugins installed, about twenty Cortex rituals were listed by name alone,
// with nothing to route a request to them. 2.41.4 cut the descriptions from 14,847 characters to
// about 8,100. These limits keep them from growing back one edit at a time, and stop two rituals
// from claiming one trigger phrase, which leaves the model to pick between them at random.
const DESCRIPTION_MAX = 320;
const DESCRIPTIONS_TOTAL_MAX = 6800;

test("model-invocable descriptions stay short, in total and each, and no two claim one trigger", () => {
  const skillsDir = join(REPO_ROOT, "skills");
  let total = 0;
  const owner = new Map();
  for (const name of readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory())) {
    const src = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");
    if (/^disable-model-invocation:\s*true$/m.test(src)) continue;
    const desc = (/^description: (.*)$/m.exec(src)?.[1] ?? "").trim();
    assert.ok(desc.length <= DESCRIPTION_MAX, `${name}: description is ${desc.length} characters (max ${DESCRIPTION_MAX})`);
    total += desc.length;
    for (const [, phrase] of desc.matchAll(/"([^"]+)"/g)) {
      const key = phrase.toLowerCase();
      assert.ok(!owner.has(key), `"${phrase}" is a trigger of both ${owner.get(key)} and ${name}`);
      owner.set(key, name);
    }
  }
  assert.ok(total <= DESCRIPTIONS_TOTAL_MAX, `model-invocable descriptions total ${total} characters (max ${DESCRIPTIONS_TOTAL_MAX})`);
});

test("the once-only rituals stay user-invocable only", () => {
  // These are destructive or one-time. The flag is easy to drop in an unrelated frontmatter edit,
  // and nothing else would notice until an agent auto-fired /migrate-legacy-engine on someone's repo.
  for (const name of ["personal-setup", "migrate-legacy-engine", "create-team", "connect-mcp"]) {
    const src = readFileSync(join(REPO_ROOT, "skills", name, "SKILL.md"), "utf8");
    assert.match(src, /^disable-model-invocation:\s*true$/m, `${name} must not be model-invocable`);
  }
});

test("/setup-repo is model-invocable, and its consent gate is what protects the repo", () => {
  // It carried disable-model-invocation alongside the destructive rituals above, with no stated
  // reason — it only reads. The flag was inherited, and it blocked the sequence from ever starting
  // on its own. What protects a repo is not the flag but the gate: nothing is written until the
  // user says yes. See docs/adr/0005-the-install-sequence-may-start-itself.md.
  const src = readFileSync(join(REPO_ROOT, "skills", "setup-repo", "SKILL.md"), "utf8");
  assert.doesNotMatch(
    src,
    /^disable-model-invocation:\s*true$/m,
    "setup-repo must stay model-invocable — the consent gate is the control, not the flag",
  );
  assert.match(
    src,
    /ask before writing anything/i,
    "the consent gate must be stated in the skill, since it replaces the flag as the protection",
  );

  // The other half of ADR 0005's bargain. Letting an agent start the sequence is only tolerable
  // because the sequence asks first and writes once — the offers are walked with nothing on disk,
  // then a single playback gates every write. Drop the playback and "model-invocable" stops being
  // a convenience and becomes an agent editing a repo it wandered into, so the two are tested
  // together and fail together.
  assert.match(
    src,
    /Take \*\*one\*\* confirmation for the whole set/,
    "the single-confirmation playback must be stated — it is what makes walking the offers safe",
  );
  assert.match(
    src,
    /prints the \*\*ranked worklist\*\*[\s\S]*writes nothing at all/,
    "the offer walk must state that it writes nothing; a wizard that already wrote is not asking",
  );
});

test("/handover-notes makes its artifact say it is a record, not instructions", () => {
  // The handoff note is written in one session and read whole by a fresh agent in the next, and
  // its content is inherently command-shaped — the skill requires a "suggested skills" section.
  // "ran /merge-work on the release branch" reads to a reader with no memory exactly like an instruction
  // to run /merge-work; a peer harness shipped that failure and re-ran a recalled command, duplicating
  // branches. The fence therefore has to travel INSIDE the artifact, because the artifact is what
  // gets read — a warning living only here in SKILL.md is one the next agent never sees.
  //
  // This is ADR 0016's second case: the promise needs judgment, so it stays prose and the prose is
  // tested. The assertion is on the two properties the frame must carry, not on the sentence's
  // wording, so rephrasing it stays legal and deleting its meaning does not.
  const src = readFileSync(join(REPO_ROOT, "skills", "handover-notes", "SKILL.md"), "utf8");
  assert.match(
    src,
    /already happened/i,
    "the handoff artifact must state that its content is a past record, not a live instruction",
  );
  assert.match(
    src,
    /stale[\s\S]{0,120}let them decide|let them decide[\s\S]{0,120}stale/i,
    "it must mark commands in it stale AND hand the decision to the user; either half alone re-runs",
  );
});

test("/migrate-legacy-engine tells the retired engine's MCP entry from a current Cortex registration", () => {
  // Cortex's own server was documented under the name `ai-os`, with AI_OS_ROOT, until #552, and
  // this ritual told its reader to remove "the `ai-os` server entry". By name the two are the same
  // entry, so a working brain registration was on the removal list. What marks the engine is where
  // its entry points — the repo's own `.ai-os/` — and that needs a person to read a config, so it
  // stays prose and the prose is tested (ADR 0016). Properties, not wording.
  const src = readFileSync(join(REPO_ROOT, "skills", "migrate-legacy-engine", "SKILL.md"), "utf8");
  const section = (n) => src.slice(src.indexOf(`## Step ${n} `), src.indexOf(`## Step ${n + 1} `));
  const detect = section(1);
  const remove = section(5);
  assert.ok(detect.length > 200 && remove.length > 200, "both steps were found");

  assert.match(detect, /points? (at|into) `\.ai-os\/`/, "Step 1 names what marks the engine's entry: it points at .ai-os/");
  assert.match(detect, /mcp\/server\.js/, "Step 1 names what a current Cortex registration runs");
  assert.match(detect, /CORTEX_ROOT/, "and the variable it carries now");
  assert.match(detect, /AI_OS_ROOT/, "and the one an older registration carries");
  assert.match(detect, /not (the|an?) (old |retired )?engine|is not engine|leave it/i, "and says that one is not the engine");
  assert.doesNotMatch(detect, /and an `ai-os` entry in `\.mcp\.json`/, "the name alone is no longer the test");

  assert.doesNotMatch(remove, /remove just the `ai-os` server entry/, "Step 5 does not remove an entry by its name");
  assert.match(remove, /`\.ai-os\/`/, "it removes the entry that points at .ai-os/");
  assert.match(remove, /mcp\/server\.js|Cortex registration/, "and says the Cortex registration stays");
});

test("no ritual identifies the retired engine by the name `ai-os` alone", () => {
  // /install-project made the same mistake one ritual over, until it was folded into /setup-repo.
  for (const skill of ["migrate-legacy-engine"]) {
    const src = readFileSync(join(REPO_ROOT, "skills", skill, "SKILL.md"), "utf8");
    assert.doesNotMatch(src, /an `ai-os` entry in `\.mcp\.json`/, `${skill}: say what the entry points at, not what it is called`);
  }
});

test("skills referenced by other skills exist", () => {
  // A ritual that hands off to a skill nobody wrote is a broken promise in output users read —
  // exactly how /write-context-docs came to be referenced before it existed.
  const skillsDir = join(REPO_ROOT, "skills");
  //
  // 3.0.0 gave every ritual a plain name, so any hyphenated `/command` is checked, not only the
  // `cortex-*` ones the old names made easy to spot. These are the hyphenated names a skill may
  // mention that are not Cortex rituals: two skills /suggest-skills writes into a target repo, and
  // two rituals folded away in 2.42.0 that a skill names so a user typing them lands somewhere.
  const NOT_RITUALS = new Set(["plan-feature", "investigate-bug", "setup-plugins", "install-project"]);
  const present = new Set(readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory()));
  const missing = new Set();
  for (const name of present) {
    const src = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");
    for (const m of src.matchAll(/`\/([a-z]+(?:-[a-z]+)+)`/g)) {
      const ref = m[1];
      if (!present.has(ref) && !NOT_RITUALS.has(ref)) missing.add(`${name} → /${ref}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test("every ritual declares a capability floor", () => {
  // Self-hosted and small-model setups were a stated audience with nothing to consult: a ritual that
  // needs multi-round judgment looked exactly like one that appends a line to a file. The failure is
  // not a crash — a weak model runs /summarize-files and writes plausible, wrong summaries into recall,
  // and nobody notices. Declaring the floor is what lets a setup decide before running, rather than
  // discovering afterwards.
  //
  // Asserted for EVERY skill rather than a named list, so a new ritual cannot ship undeclared.
  const skillsDir = join(REPO_ROOT, "skills");
  const names = readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory());
  const VALID = new Set(["mechanical", "judgment", "strong"]);
  const bad = [];

  for (const name of names) {
    const { top, metadata } = frontmatterOf(readFileSync(join(skillsDir, name, "SKILL.md"), "utf8"));
    // Top-level, Claude Code ignores the key without a word; `metadata:` is the documented home for
    // data a tool reads, and the one nested map tools/cortex-frontmatter.mjs admits.
    if ("capability" in top) bad.push(`${name}: capability is a top-level key — it belongs under metadata:`);
    const cap = metadata.capability;
    if (!cap) { bad.push(`${name}: no metadata.capability declared`); continue; }
    if (!VALID.has(cap)) bad.push(`${name}: unknown capability "${cap}"`);
  }

  assert.deepEqual(bad, [], `capability floor problems:\n${bad.join("\n")}`);
});

test("a ritual's effort follows its capability floor", () => {
  // Opus 5.5 defaults to medium effort and the docs say to set it deliberately (core/claude-code.js,
  // model.effort.default-medium). The floor already says how hard a ritual is, so effort is read off
  // it rather than chosen a second time per skill: mechanical → low, strong → high, judgment → the
  // default, stated by leaving the key out. A second, hand-picked value per skill would drift from
  // the floor the first time either was edited alone.
  const skillsDir = join(REPO_ROOT, "skills");
  const names = readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory());
  const WANT = { mechanical: "low", judgment: undefined, strong: "high" };
  const bad = [];
  for (const name of names) {
    const { top, metadata } = frontmatterOf(readFileSync(join(skillsDir, name, "SKILL.md"), "utf8"));
    const want = WANT[metadata.capability];
    if (top.effort !== want) bad.push(`${name}: capability ${metadata.capability} wants effort ${want ?? "(absent)"}, has ${top.effort ?? "(absent)"}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("a ritual above the mechanical floor says what to do when the floor is not met", () => {
  // A declared floor that offers no alternative is a wall. `strong` rituals are the ones a
  // self-hosted setup is most likely to fail, so each must either degrade or say plainly that it
  // cannot — silence leaves the user to find out by reading bad output.
  const skillsDir = join(REPO_ROOT, "skills");
  const names = readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory());
  const missing = [];

  for (const name of names) {
    const src = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");
    if (frontmatterOf(src).metadata.capability !== "strong") continue;
    if (!/## When the floor is not met/m.test(src)) missing.push(name);
  }

  assert.deepEqual(missing, [], `these declare capability: strong but never say what a weaker setup should do:\n${missing.join("\n")}`);
});

test("a skill invokes Cortex's own scripts through the plugin root, never a repo-relative path", () => {
  // Rituals run INSIDE a target repo, where `index/` does not exist — the plugin lives in the
  // plugin cache. A skill telling the agent to run `node index/cortex-impact.mjs` fails with
  // MODULE_NOT_FOUND, and the agent that does not silently substitute an absolute path reports the
  // ritual as broken. Five skills carried 21 of these; two were added the same week, which is why
  // this is a test and not a note. The check is on the invocation, so a prose mention of a filename
  // is unaffected.
  const skillsDir = join(REPO_ROOT, "skills");
  const offenders = [];
  for (const name of readdirSync(skillsDir)) {
    const file = join(skillsDir, name, "SKILL.md");
    let src;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      continue; // not a skill directory
    }
    src.split(/\r?\n/).forEach((line, i) => {
      // `node <dir>/x.mjs` where <dir> is one of ours and the path is not rooted at the plugin.
      const m = line.match(/node\s+"?(?!\$\{CLAUDE_PLUGIN_ROOT\})(index|core|mcp|tools)\/[\w.-]+\.(mjs|js)/);
      if (m) offenders.push(`${name}/SKILL.md:${i + 1}  ${line.trim()}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `these invoke a Cortex script by a path that does not exist inside a target repo:\n${offenders.join("\n")}`,
  );
});

test("every skill that can create .cortex/ states the consent gate", () => {
  // ADR 0005 moved the protection from an invocation flag to "a consent gate on the first write",
  // and says plainly that the missing flag "is only safe while the gate is present". The gate was
  // written into /setup-repo and nowhere else, while /write-area-brief, /suggest-skills and
  // /summarize-files can all reach that first write on a repo where nothing has run — and one of them
  // did, creating .cortex/ on a user who was never asked.
  //
  // The .gitignore half now happens in code (index/lib/generated.mjs), because a machine can be
  // relied on to remember it. The asking cannot be, so it is checked here instead.
  const skillsDir = join(REPO_ROOT, "skills");
  const GATE = /`\.cortex\/` does not exist|never creates `\.cortex\/`/;
  const silent = [];
  for (const name of readdirSync(skillsDir)) {
    const file = join(skillsDir, name, "SKILL.md");
    let src;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    // Anything that runs the indexer, or writes under .cortex/ itself, can be the first write.
    const canCreate = /cortex-index\.mjs|writes `\.cortex\//.test(src);
    if (canCreate && !GATE.test(src)) silent.push(name);
  }
  assert.deepEqual(
    silent,
    [],
    `these can create .cortex/ without saying the user must be asked first:\n${silent.join("\n")}`,
  );
});

test("the authoring rituals state the official limits, in the official units", async () => {
  // ADR 0017 recorded two drifts: /skill-creator told authors ~500 WORDS where Anthropic's skills
  // page says 500 LINES, and /write-agent-docs cited only its upstream, never the pages the rules
  // come from. Both are prose a model reads, so the guarantee is that the prose is there (ADR 0016),
  // with the number and the pages read from core/claude-code.js rather than typed a second time.
  const { RULES, limit } = await import("../claude-code.js");
  const creator = readFileSync(join(REPO_ROOT, "skills", "write-agent-docs", "NEW-SKILL.md"), "utf8");
  assert.ok(creator.includes(`${limit("skill.body.max-lines")} **lines**`), "NEW-SKILL.md states the body limit in lines");
  assert.doesNotMatch(creator, /\d+\s+words/i, "and no longer states it in words");

  // Five families are not about writing a document an agent reads: MCP output limits, the
  // permission rules for unattended runs (which paths a headless session may write), mods, which
  // are code that runs inside Claude Code, the plugin layout (which folder is a plugin), and
  // settings files with their permission rules, which are JSON that Claude Code reads. Three more
  // pages say how Claude Code behaves around a document, not how to write one: what the managed
  // Code Review does with REVIEW.md, agent teams, and worktrees. The Claude Ship pages (Approvals,
  // /ship and /steward) say what a pull request agent does with a repo, not how to write a document.
  // The hooks guide is the hooks reference's walkthrough, and the reference is the page the skill links.
  const writing = readFileSync(join(REPO_ROOT, "skills", "write-agent-docs", "SKILL.md"), "utf8");
  const pages = [...new Set(RULES.map((r) => r.source))].filter(
    (url) =>
      !/\/(mcp|permission-modes|headless|plugins-reference|plugin-marketplaces|settings|permissions|code-review(-[a-z-]+)?|approvals|ship-command-troubleshooting|agent-teams|worktrees|hooks-guide)$/.test(url) &&
      !url.includes("/plugins/"),
  );
  const uncited = pages.filter((url) => !writing.includes(`(${url})`));
  assert.deepEqual(uncited, [], "/write-agent-docs links every page an authoring rule is vendored from");
});
